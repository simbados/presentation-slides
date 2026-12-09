#!/usr/bin/env node
// Zero-dependency dev server for the deck (Node >= 20, built-in modules only).
//
// It does three things:
//   1. serves the deck as static files,
//   2. stores presenter comments in ./comments.json (REST API under /api/comments),
//   3. pushes live-reload events (Server-Sent Events on /api/events) when files change.
//
// Usage:
//   node serve.js                      → http://127.0.0.1:8080
//   PORT=3000 node serve.js
//   HOST=0.0.0.0 node serve.js         → reachable from other machines (e.g. from a sandbox)

import http from 'node:http';
import { promises as fsp, createReadStream, realpathSync, watch } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Resolved so symlinked checkouts (e.g. macOS /tmp → /private/tmp) compare correctly with realpath().
const ROOT = realpathSync(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const COMMENTS_FILE = path.join(ROOT, 'comments.json');
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT_CHARS = 10_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.pdf': 'application/pdf',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Comment storage
// ---------------------------------------------------------------------------

async function readComments() {
  let raw;
  try {
    raw = await fsp.readFile(COMMENTS_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, comments: [] };
    throw err;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new HttpError(500, `comments.json is not valid JSON: ${err.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(500, 'comments.json must contain an object like { "version": 1, "comments": [] }');
  }
  if (!Array.isArray(data.comments)) data.comments = [];
  data.version ??= 1;
  return data;
}

// All writes go through one promise chain so concurrent requests never
// interleave their read-modify-write cycles. Writes are atomic (tmp + rename).
let writeChain = Promise.resolve();
function mutateComments(mutator) {
  const run = writeChain.then(async () => {
    const data = await readComments();
    const result = mutator(data);
    const tmp = `${COMMENTS_FILE}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n');
    await fsp.rename(tmp, COMMENTS_FILE);
    return result;
  });
  writeChain = run.catch(() => {});
  return run;
}

function cleanText(text) {
  if (typeof text !== 'string') throw new HttpError(400, 'text must be a string');
  const trimmed = text.trim();
  if (!trimmed) throw new HttpError(400, 'text must not be empty');
  if (trimmed.length > MAX_TEXT_CHARS) throw new HttpError(400, `text exceeds ${MAX_TEXT_CHARS} characters`);
  return trimmed;
}

function cleanSlide(slide) {
  if (typeof slide !== 'string' || slide.length > 300 || !/^[\w-][\w./-]*\.html$/.test(slide) || slide.split('/').some((p) => p === '..' || p === '.')) {
    throw new HttpError(400, 'slide must be a relative path to an .html slide file');
  }
  return slide;
}

function cleanAnchor(anchor) {
  if (anchor == null) return null;
  if (typeof anchor !== 'object' || Array.isArray(anchor)) throw new HttpError(400, 'anchor must be an object or null');
  const out = {};
  if (anchor.selector != null) {
    if (typeof anchor.selector !== 'string' || anchor.selector.length > 500) throw new HttpError(400, 'anchor.selector must be a string');
    out.selector = anchor.selector;
  }
  for (const key of ['x', 'y']) {
    if (anchor[key] == null) continue;
    const n = Number(anchor[key]);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new HttpError(400, `anchor.${key} must be a number between 0 and 1`);
    out[key] = Math.round(n * 10000) / 10000;
  }
  if (anchor.label != null) {
    if (typeof anchor.label !== 'string' || anchor.label.length > 200) throw new HttpError(400, 'anchor.label must be a short string');
    out.label = anchor.label;
  }
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'request body too large');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'invalid JSON body');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON body must be an object');
  return body;
}

// Mutating requests must be same-origin. Requiring a JSON content type forces
// browsers to send a CORS preflight for cross-site requests, which we never
// answer, and the Origin check covers the remaining cases.
function assertWritable(req, needsBody) {
  const origin = req.headers.origin;
  if (origin) {
    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (originHost !== req.headers.host) throw new HttpError(403, 'cross-origin request rejected');
  }
  if (needsBody && !(req.headers['content-type'] || '').startsWith('application/json')) {
    throw new HttpError(415, 'content-type must be application/json');
  }
}

// ---------------------------------------------------------------------------
// Live reload (Server-Sent Events)
// ---------------------------------------------------------------------------

const sseClients = new Set();

function handleEvents(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });
  res.write('retry: 1000\n\n');
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
}

function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) client.write(frame);
}

setInterval(() => {
  for (const client of sseClients) client.write(': ping\n\n');
}, 25_000).unref();

function startWatcher() {
  const pending = new Set();
  let timer = null;
  const flush = () => {
    const files = [...pending];
    pending.clear();
    const onlyComments = files.every((f) => f === 'comments.json');
    broadcast(onlyComments ? 'comments' : 'reload', { files });
  };
  try {
    const watcher = watch(ROOT, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const file = filename.split(path.sep).join('/');
      const parts = file.split('/');
      if (parts.some((p) => p.startsWith('.')) || parts[0] === 'node_modules' || file.endsWith('.tmp')) return;
      pending.add(file);
      clearTimeout(timer);
      timer = setTimeout(flush, 150);
    });
    watcher.on('error', (err) => console.warn(`Live reload stopped: ${err.message}`));
  } catch (err) {
    console.warn(`Live reload disabled: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (pathname === '/api/events' && req.method === 'GET') return handleEvents(req, res);

  if (pathname === '/api/comments') {
    if (req.method === 'GET') return sendJson(res, 200, await readComments());
    if (req.method === 'POST') {
      assertWritable(req, true);
      const body = await readJsonBody(req);
      const now = new Date().toISOString();
      const comment = {
        id: crypto.randomUUID(),
        slide: cleanSlide(body.slide),
        anchor: cleanAnchor(body.anchor),
        text: cleanText(body.text),
        created: now,
        updated: now,
      };
      await mutateComments((data) => data.comments.push(comment));
      return sendJson(res, 201, comment);
    }
    throw new HttpError(405, 'method not allowed');
  }

  const match = pathname.match(/^\/api\/comments\/([\w-]{1,64})$/);
  if (match) {
    const id = match[1];
    if (req.method === 'PATCH') {
      assertWritable(req, true);
      const body = await readJsonBody(req);
      const patch = {};
      if ('text' in body) patch.text = cleanText(body.text);
      if ('anchor' in body) patch.anchor = cleanAnchor(body.anchor);
      const updated = await mutateComments((data) => {
        const comment = data.comments.find((c) => c.id === id);
        if (!comment) throw new HttpError(404, 'comment not found');
        Object.assign(comment, patch, { updated: new Date().toISOString() });
        return comment;
      });
      return sendJson(res, 200, updated);
    }
    if (req.method === 'DELETE') {
      assertWritable(req, false);
      await mutateComments((data) => {
        const index = data.comments.findIndex((c) => c.id === id);
        if (index === -1) throw new HttpError(404, 'comment not found');
        data.comments.splice(index, 1);
      });
      return sendJson(res, 200, { ok: true });
    }
    throw new HttpError(405, 'method not allowed');
  }

  throw new HttpError(404, 'unknown API route');
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');

  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'bad path');
  }
  const segments = decoded.split('/').filter(Boolean);
  // Blocks "..", dotfiles and dot-directories (.git, .env, ...).
  if (decoded.includes('\0') || segments.some((s) => s.startsWith('.') || s.includes('\\'))) {
    throw new HttpError(404, 'not found');
  }

  let file = path.join(ROOT, ...segments);
  let stat = await fsp.stat(file).catch(() => null);
  if (stat?.isDirectory()) {
    file = path.join(file, 'index.html');
    stat = await fsp.stat(file).catch(() => null);
  }
  if (!stat?.isFile()) throw new HttpError(404, 'not found');

  // Refuse symlinks that point outside the deck or into dot-directories (.git, .env, ...).
  const real = await fsp.realpath(file).catch(() => null);
  if (!real || !real.startsWith(ROOT + path.sep)) throw new HttpError(404, 'not found');
  if (path.relative(ROOT, real).split(path.sep).some((s) => s.startsWith('.'))) throw new HttpError(404, 'not found');

  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  // pipeline() destroys both streams on error or early client disconnect
  // (e.g. a file replaced between stat() and open() during live reload).
  await pipeline(createReadStream(real), res).catch((err) => {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn(`Error serving ${file}: ${err.message}`);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else await serveStatic(req, res, url);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return res.end();
    sendJson(res, status, { error: err.message });
  }
});

startWatcher();
server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
  console.log(`Deck:      http://${shown}:${PORT}/`);
  console.log(`Presenter: http://${shown}:${PORT}/presenter.html`);
  console.log(`Comments:  ${path.relative(process.cwd(), COMMENTS_FILE) || 'comments.json'}`);
});
