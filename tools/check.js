#!/usr/bin/env node
// Validates the deck without a browser. Meant for agents to run after editing.
//
// Usage:
//   node tools/check.js          → prints errors/warnings, exit code 1 on errors
//
// Checks: deck.json shape, slide files exist and follow the slide contract,
// duplicate ids, comment anchors (data-for="#id") point at real elements,
// theme/logo files exist, comments.json is valid, slide files not in the deck,
// and nothing loads from another host (the deck's CSP blocks it in the browser).

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const warnings = [];
const error = (where, msg) => errors.push(`${where}: ${msg}`);
const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

const exists = (rel) => fsp.access(path.join(ROOT, rel)).then(() => true, () => false);
const isRemote = (ref) => /^(https?:)?\/\//i.test(ref);
const REMOTE_HINT = 'the deck blocks other hosts; download the file into assets/ or theme/';

function stripComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

// Code samples and scripts may contain id="…"/src="…" text that is not markup.
// Their contents are emptied, but their opening tags (with id, src, …) stay.
function emptyNonMarkup(html) {
  return html.replace(/<(pre|code|script|style)\b([^>]*)>[\s\S]*?<\/\1\s*>/gi, '<$1$2></$1>');
}

function contentsOf(html, tag) {
  return [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi'))].map((m) => m[1]);
}

// url(…) and @import references in CSS text.
function cssRefs(css) {
  const refs = [...css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)].map((m) => m[2]);
  for (const m of css.matchAll(/@import\s+(['"])(.*?)\1/gi)) refs.push(m[2]);
  return refs;
}

// Checks one URL used by the deck. Paths resolve against `base` (the deck root
// for slides, the stylesheet's folder for theme CSS).
//   checkRef('slides/x.html', 'assets/a.png')             → error if missing
//   checkRef('slides/x.html', 'https://cdn.test/a.js')    → error (other host)
//   checkRef('slides/x.html', 'https://x.test', { link: true }) → fine (a link)
async function checkRef(where, ref, { base = '', link = false, tag = '' } = {}) {
  ref = ref.trim();
  if (!ref || ref.startsWith('#') || /^(mailto|tel):/i.test(ref)) return;
  if (isRemote(ref)) {
    if (!link) error(where, `loads ${ref} from another host: ${REMOTE_HINT}`);
    return;
  }
  if (/^javascript:/i.test(ref)) return error(where, `javascript: URLs are not allowed (${ref})`);
  // The deck's CSP only allows data: for images, fonts and media.
  if (/^data:/i.test(ref) && ['script', 'iframe', 'frame', 'object', 'embed'].includes(tag)) {
    return error(where, `<${tag}> can't load a data: URL (blocked by the deck); use a file in assets/`);
  }
  if (/^[a-z][\w+.-]*:/i.test(ref)) return; // data:, blob: …
  let rel = ref.split(/[?#]/)[0];
  try {
    rel = decodeURI(rel);
  } catch {}
  if (!rel) return;
  const target = rel.startsWith('/') ? rel.slice(1) : path.posix.join(base, rel);
  const abs = path.resolve(ROOT, target);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) {
    return error(where, `${ref} points outside the deck folder; the server won't serve it`);
  }
  if (!(await exists(target))) error(where, `referenced file not found: ${ref} (paths are relative to ${base ? `${base}/` : 'the deck root'})`);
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

  const markup = emptyNonMarkup(html);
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

  // Every URL in the slide: attributes on any tag (links to other sites are
  // fine, loading from them is not), inline styles and <style> blocks.
  // Asset URLs resolve relative to the deck root (index.html), not the slide file.
  const styles = contentsOf(html, 'style');
  for (const m of markup.matchAll(/<([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const tag = m[1].toLowerCase();
    // Attribute values may be double-quoted, single-quoted or unquoted (src=a.png).
    for (const a of m[2].matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      const name = a[1].toLowerCase();
      const value = a[2] ?? a[3] ?? a[4];
      if (name === 'style') styles.push(value);
      else if (name === 'srcset') for (const part of value.split(',')) await checkRef(where, part.trim().split(/\s+/)[0]);
      else if (['src', 'href', 'xlink:href', 'poster', 'data', 'action', 'formaction'].includes(name)) {
        await checkRef(where, value, { link: tag === 'a' && name.endsWith('href'), tag });
      }
    }
  }
  // CSS comments may hold old, unused url(…)s: ignore them.
  const cleanStyles = styles.map((css) => css.replace(/\/\*[\s\S]*?\*\//g, ''));
  for (const css of cleanStyles) for (const ref of cssRefs(css)) await checkRef(where, ref);

  // URLs in script code: http(s)://… (also localhost and IPs) and
  // protocol-relative '//host/…' inside a string (not a // comment).
  for (const script of contentsOf(html, 'script')) {
    const urls = script.matchAll(/\bhttps?:\/\/[\w.-]+(?::\d+)?[^\s'"`)]*|(?<=['"`])\/\/[\w-][\w.-]*[^\s'"`)]*/gi);
    for (const url of new Set([...urls].map((m) => m[0]))) warn(where, `script mentions ${url}: requests to other hosts are blocked by the deck`);
  }

  // Same threshold as AGENTS.md. Text inside <pre>/<code> doesn't count.
  const sizes = [...[markup, ...cleanStyles].join('\n').matchAll(/font-size\s*:\s*(\d+)px/g)].map((m) => Number(m[1]));
  if (sizes.some((s) => s < 24)) warn(where, 'font-size below 24px is hard to read when projected (1920×1080 canvas)');
}

// Theme stylesheets: remote @import/url() are errors, local ones must exist.
async function checkThemeCss(file) {
  let css;
  try {
    css = await fsp.readFile(path.join(ROOT, file), 'utf8');
  } catch {
    return;
  }
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const ref of cssRefs(css)) await checkRef(file, ref, { base: path.posix.dirname(file) });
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
    if (isRemote(t)) error('deck.json', `theme ${t} is on another host: ${REMOTE_HINT}`);
    else if (!(await exists(t))) error('deck.json', `theme file not found: ${t}`);
    else await checkThemeCss(t);
  }
  const logo = deck.branding?.logo;
  if (logo && typeof logo !== 'string') error('deck.json', 'branding.logo must be a path');
  else if (logo && isRemote(logo)) error('deck.json', `branding.logo ${logo} is on another host: ${REMOTE_HINT}`);
  else if (logo && !logo.startsWith('data:') && !(await exists(logo))) error('deck.json', `branding.logo not found: ${logo}`);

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
