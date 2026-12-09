#!/usr/bin/env node
// Validates the deck without a browser. Meant for agents to run after editing.
//
// Usage:
//   node tools/check.js          → prints errors/warnings, exit code 1 on errors
//
// Checks: deck.json shape, slide files exist and follow the slide contract,
// duplicate ids, comment anchors (data-for="#id") point at real elements,
// theme/logo files exist, comments.json is valid, slide files not in the deck.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const warnings = [];
const error = (where, msg) => errors.push(`${where}: ${msg}`);
const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

const exists = (rel) => fsp.access(path.join(ROOT, rel)).then(() => true, () => false);
const isRemote = (ref) => /^(https?:)?\/\//.test(ref) || ref.startsWith('data:');

function stripComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

// Code samples and scripts may contain id="…"/src="…" text that is not markup.
function stripNonMarkup(html) {
  return html.replace(/<(pre|code|script|style)\b[\s\S]*?<\/\1>/gi, '');
}

function idsIn(html) {
  return [...html.matchAll(/\sid\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]);
}

async function checkSlide(src, allIds) {
  const where = src;
  if (!/^[\w-][\w./-]*\.html$/.test(src) || src.split('/').some((p) => p === '..' || p === '.')) {
    return error(where, 'slide path must be a relative .html path (no leading "/", no "..")');
  }
  let html;
  try {
    html = stripComments(await fsp.readFile(path.join(ROOT, src), 'utf8'));
  } catch {
    return error(where, 'file not found');
  }

  const sections = html.match(/<section\b[^>]*\bclass\s*=\s*["'][^"']*\bslide\b[^"']*["']/g) || [];
  if (sections.length === 0) error(where, 'missing <section class="slide">');
  if (sections.length > 1) error(where, `found ${sections.length} <section class="slide"> elements; use exactly one per file`);
  if (/<(html|head|body)\b/i.test(html)) error(where, 'must be a fragment: remove <html>, <head> and <body>');
  if (!/data-title\s*=/.test(html)) warn(where, 'no data-title on the section (used in overview and presenter view)');

  const markup = stripNonMarkup(html);
  const ids = idsIn(markup);
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) error(where, `duplicate id "${id}"`);
    seen.add(id);
    if (allIds.has(id)) warn(where, `id "${id}" is also used in ${allIds.get(id)}; prefix ids with the slide name`);
    else allIds.set(id, src);
  }

  for (const m of markup.matchAll(/<aside\b[^>]*\bdata-for\s*=\s*["']([^"']*)["']/g)) {
    const selector = m[1].trim();
    if (!selector) error(where, 'empty data-for on a comment');
    else if (/^#[\w-]+$/.test(selector) && !seen.has(selector.slice(1))) error(where, `comment data-for="${selector}" matches no element id in this slide`);
  }

  for (const m of markup.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#]+)["']/g)) {
    const ref = m[1];
    if (isRemote(ref) || ref.startsWith('mailto:')) {
      if (/^(https?:)?\/\//.test(ref)) warn(where, `remote asset ${ref} will not load offline`);
      continue;
    }
    // Asset URLs resolve relative to the deck root (index.html), not the slide file.
    if (!(await exists(ref.split('?')[0]))) error(where, `referenced file not found: ${ref} (paths are relative to the deck root)`);
  }

  if (/style\s*=\s*["'][^"']*font-size\s*:\s*(\d+)px/.test(html)) {
    const sizes = [...html.matchAll(/font-size\s*:\s*(\d+)px/g)].map((m) => Number(m[1]));
    if (sizes.some((s) => s < 20)) warn(where, 'font-size below 20px is unreadable on a 1920×1080 slide');
  }
}

async function main() {
  let deck;
  try {
    deck = JSON.parse(await fsp.readFile(path.join(ROOT, 'deck.json'), 'utf8'));
  } catch (err) {
    error('deck.json', err.code === 'ENOENT' ? 'not found' : `invalid JSON: ${err.message}`);
    return report();
  }

  if (!deck || typeof deck !== 'object' || Array.isArray(deck)) {
    error('deck.json', 'must contain a JSON object');
    return report();
  }
  if (!Array.isArray(deck.slides) || !deck.slides.length) error('deck.json', '"slides" must be a non-empty array');
  const slides = (Array.isArray(deck.slides) ? deck.slides : []).map((s) => (typeof s === 'string' ? s : s?.src));
  if (slides.some((s) => typeof s !== 'string')) error('deck.json', 'every slide must be a path string or { "src": "…" }');
  const dupes = slides.filter((s, i) => slides.indexOf(s) !== i);
  for (const d of new Set(dupes)) error('deck.json', `slide listed twice: ${d}`);

  for (const t of [].concat(deck.theme || [])) {
    if (typeof t !== 'string') {
      error('deck.json', '"theme" must be a path or a list of paths');
      continue;
    }
    if (!isRemote(t) && !(await exists(t))) error('deck.json', `theme file not found: ${t}`);
  }
  const logo = deck.branding?.logo;
  if (logo && typeof logo !== 'string') error('deck.json', 'branding.logo must be a path');
  else if (logo && !isRemote(logo) && !(await exists(logo))) error('deck.json', `branding.logo not found: ${logo}`);

  const allIds = new Map();
  for (const src of slides.filter((s) => typeof s === 'string')) await checkSlide(src, allIds);

  const listed = new Set(slides);
  const files = await fsp.readdir(path.join(ROOT, 'slides')).catch(() => []);
  for (const f of files) {
    if (f.endsWith('.html') && !listed.has(`slides/${f}`)) warn(`slides/${f}`, 'not listed in deck.json (it will not be shown)');
  }

  try {
    const data = JSON.parse(await fsp.readFile(path.join(ROOT, 'comments.json'), 'utf8'));
    if (!data || typeof data !== 'object' || !Array.isArray(data.comments)) {
      error('comments.json', 'must be an object with a "comments" array');
    } else for (const c of data.comments) {
      if (!listed.has(c?.slide)) warn('comments.json', `comment ${c?.id} refers to ${c?.slide}, which is not in the deck`);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') error('comments.json', `invalid JSON: ${err.message}`);
  }

  report(slides.length);
}

function report(count) {
  for (const w of warnings) console.log(`warning  ${w}`);
  for (const e of errors) console.log(`error    ${e}`);
  const summary = `${count ?? 0} slides · ${errors.length} error(s) · ${warnings.length} warning(s)`;
  console.log(errors.length ? `✗ ${summary}` : `✓ ${summary}`);
  process.exit(errors.length ? 1 : 0);
}

main();
