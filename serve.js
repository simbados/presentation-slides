#!/usr/bin/env node
// Zero-dependency dev server for the deck (Node >= 20, built-in modules only).
//
// It does four things:
//   1. serves the deck as static files,
//   2. stores presenter comments in ./comments.json (REST API under /api/comments),
//   3. lets the presenter edit or delete agent comments in slide files (/api/agent-comments),
//   4. pushes live-reload events (Server-Sent Events on /api/events) when files change.
//
// Usage:
//   node serve.js                      → http://127.0.0.1:8080
//   PORT=3000 node serve.js
//   HOST=0.0.0.0 node serve.js         → reachable from other machines (e.g. from a sandbox)
//
// Every response carries a Content-Security-Policy that only allows the deck's
// own server: slides can't load scripts, styles, fonts, images or data from
// other hosts (inline <script> and styles in slides still work).

import http from 'node:http';
import { promises as fsp, createReadStream, realpathSync, watch } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { findCommentAsides, isSafeCommentHtml } from './engine/comment-source.js';

// Resolved so symlinked checkouts (e.g. macOS /tmp → /private/tmp) compare correctly with realpath().
const ROOT = realpathSync(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const COMMENTS_FILE = path.join(ROOT, 'comments.json');
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT_CHARS = 10_000;

// Bound to this machine only? Then requests must also name this machine in
// their Host header, which defeats DNS rebinding (a website pointing its own
// domain at 127.0.0.1 to read or rewrite the deck).
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const LOOPBACK_ONLY = LOOPBACK_HOSTS.has(HOST) || HOST.startsWith('127.');

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

// Repo files the browser never needs. Served decks expose only the shells,
// deck.json, engine/, slides/, theme/ and assets/ (and anything else you add).
const PRIVATE_FILES = new Set(['serve.js', 'package.json', 'package-lock.json', 'comments.json']);
const PRIVATE_DIRS = new Set(['tools', 'templates', 'docs', 'node_modules']);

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
  // A wrong type must not be "repaired" to [], which would wipe it on the next save.
  if (data.comments === undefined) data.comments = [];
  else if (!Array.isArray(data.comments)) throw new HttpError(500, 'comments.json: "comments" must be an array');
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
    await writeAtomic(COMMENTS_FILE, JSON.stringify(data, null, 2) + '\n');
    return result;
  });
  writeChain = run.catch(() => {});
  return run;
}

// Write to a temp file, then rename over the target, so readers never see a
// half-written file. The temp file is removed if anything fails.
async function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fsp.writeFile(tmp, content);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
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
// Agent comments in slide files
// ---------------------------------------------------------------------------

// Slide files this server wrote, with the content it wrote. The watcher uses it
// to tell "only a comment changed" (refresh comments) from a real edit (reload).
const selfWrites = new Map();
let slideWriteChain = Promise.resolve();

// Rewrites or removes <aside class="comment"> number `index` in a slide file.
// `expected` is that aside's inner source as the browser last saw it; if the
// file has changed since, the request fails with 409 instead of editing the
// wrong comment.
//
// Usage:
//   await editAgentComment({ slide: 'slides/02-x.html', index: 0, expected: 'Old', html: 'New' });
//   await editAgentComment({ slide: 'slides/02-x.html', index: 0, expected: 'Old' }, { remove: true });
function editAgentComment(body, { remove = false } = {}) {
  const slide = cleanSlide(body.slide);
  const index = body.index;
  if (!Number.isInteger(index) || index < 0) throw new HttpError(400, 'index must be a non-negative integer');
  if (typeof body.expected !== 'string') throw new HttpError(400, 'expected must be a string');
  let html = null;
  if (!remove) {
    html = cleanText(body.html);
    if (!isSafeCommentHtml(html)) throw new HttpError(400, 'html may only contain p, br, em, strong, code, a[href], ul, ol, li');
  }

  const run = slideWriteChain.then(async () => {
    const deck = JSON.parse(await fsp.readFile(path.join(ROOT, 'deck.json'), 'utf8'));
    const listed = (Array.isArray(deck?.slides) ? deck.slides : []).map((s) => (typeof s === 'string' ? s : s?.src));
    if (!listed.includes(slide)) throw new HttpError(404, 'slide is not in deck.json');

    const real = await fsp.realpath(path.join(ROOT, slide)).catch(() => null);
    if (!real || !real.startsWith(ROOT + path.sep) || path.relative(ROOT, real).split(path.sep).some((p) => p.startsWith('.'))) {
      throw new HttpError(404, 'slide file not found');
    }
    const source = await fsp.readFile(real, 'utf8');
    const aside = findCommentAsides(source)[index];
    // Belt and braces: never write unless the match is a clean <aside …>…</aside>.
    const openTag = aside && source.slice(aside.start, aside.innerStart);
    if (aside && (!/^<aside\b[^]*>$/i.test(openTag) || /<aside\b/i.test(aside.inner) || (openTag.match(/"/g) || []).length % 2)) {
      throw new HttpError(409, 'This comment uses markup the editor cannot safely rewrite. Edit the slide file instead.');
    }
    if (!aside || aside.inner.trim() !== body.expected.trim()) {
      throw new HttpError(409, 'This comment changed in the slide file. Reload the page to get the latest version.');
    }

    let next;
    if (remove) {
      // Drop the whole line when the aside is alone on it.
      const lineStart = source.lastIndexOf('\n', aside.start - 1) + 1;
      const rest = source.slice(aside.end).match(/^[ \t]*(\r?\n|$)/);
      const alone = !source.slice(lineStart, aside.start).trim() && rest;
      next = alone ? source.slice(0, lineStart) + source.slice(aside.end + rest[0].length) : source.slice(0, aside.start) + source.slice(aside.end);
    } else {
      // Keep the whitespace around the text so the file's indentation stays.
      const lead = aside.inner.match(/^\s*/)[0];
      const trail = aside.inner.trim() ? aside.inner.match(/\s*$/)[0] : '';
      next = source.slice(0, aside.innerStart) + lead + html + trail + source.slice(aside.innerEnd);
    }

    selfWrites.set(path.relative(ROOT, real).split(path.sep).join('/'), next);
    await writeAtomic(real, next);
    return { ok: true };
  });
  slideWriteChain = run.catch(() => {});
  return run;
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
  const drop = () => sseClients.delete(res);
  req.on('close', drop);
  res.on('close', drop);
  res.on('error', drop); // a client that vanished mid-write must not crash the server
}

function sendEvent(frame) {
  for (const client of sseClients) {
    if (client.writableEnded || client.destroyed) sseClients.delete(client);
    else client.write(frame);
  }
}

function broadcast(event, data) {
  sendEvent(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

setInterval(() => sendEvent(': ping\n\n'), 25_000).unref();

function startWatcher() {
  const pending = new Set();
  let timer = null;
  const flush = async () => {
    const files = [...pending];
    pending.clear();
    // Slide files this server just rewrote (comment edits) only need their
    // comments refreshed, not a full reload that would reset the presenter's timer.
    const slideComments = [];
    const other = [];
    for (const file of files) {
      const written = selfWrites.get(file);
      const current = written == null ? null : await fsp.readFile(path.join(ROOT, file), 'utf8').catch(() => null);
      if (written != null && current === written) slideComments.push(file);
      else {
        selfWrites.delete(file);
        other.push(file);
      }
    }
    if (other.some((f) => f !== 'comments.json')) return broadcast('reload', { files });
    if (other.length) broadcast('comments', { files: other });
    if (slideComments.length) broadcast('slide-comments', { files: slideComments });
  };
  try {
    const watcher = watch(ROOT, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const file = filename.split(path.sep).join('/');
      const parts = file.split('/');
      if (parts.some((p) => p.startsWith('.')) || parts[0] === 'node_modules' || file.endsWith('.tmp') || file.endsWith('.lock')) return;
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

  if (pathname === '/api/agent-comments') {
    if (req.method !== 'PATCH' && req.method !== 'DELETE') throw new HttpError(405, 'method not allowed');
    assertWritable(req, true);
    const body = await readJsonBody(req);
    return sendJson(res, 200, await editAgentComment(body, { remove: req.method === 'DELETE' }));
  }

  throw new HttpError(404, 'unknown API route');
}

// serve.js, tools/, top-level docs (*.md) and so on: not needed by the browser.
// Compared in lower case: on case-insensitive disks (macOS) /Serve.js is serve.js.
function isPrivate(segments) {
  if (!segments.length) return false;
  const first = segments[0].toLowerCase();
  if (PRIVATE_DIRS.has(first)) return true;
  return segments.length === 1 && (PRIVATE_FILES.has(first) || first.endsWith('.md'));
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
  if (isPrivate(segments)) throw new HttpError(404, 'not found');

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
  const relParts = path.relative(ROOT, real).split(path.sep);
  if (relParts.some((s) => s.startsWith('.')) || isPrivate(relParts)) throw new HttpError(404, 'not found');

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

function hostAllowed(req) {
  if (!LOOPBACK_ONLY) return true;
  const host = (req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return LOOPBACK_HOSTS.has(host) || host === HOST.toLowerCase(); // e.g. HOST=127.0.0.2
}

const server = http.createServer(async (req, res) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  try {
    if (!hostAllowed(req)) throw new HttpError(421, 'unknown Host header; open the deck via localhost or 127.0.0.1');
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      throw new HttpError(400, 'bad request URL');
    }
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
