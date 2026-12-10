#!/usr/bin/env node
// Creates a slide file from templates/slide.html and registers it in deck.json.
//
// Usage:
//   node tools/new-slide.js "Market overview"
//   node tools/new-slide.js "Q&A" --layout statement
//   node tools/new-slide.js "Pricing" --after slides/04-results.html
//
// Prints the path of the new file. Safe to run from several agents at once:
// a lock file (deck.json.lock) makes them take turns.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAYOUTS = ['title', 'section', 'statement', 'quote', 'split', 'image', 'code', 'blank'];

function parseArgs(argv) {
  const args = { title: null, layout: null, after: null };
  const value = (i, flag) => {
    const v = argv[i];
    if (v == null || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--layout') args.layout = value(++i, a);
    else if (a === '--after') args.after = value(++i, a);
    else if (a === '-h' || a === '--help') args.help = true;
    else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else if (!args.title) args.title = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  return args;
}

function slugify(text) {
  return (
    text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '') // combining accents (é → e)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'slide'
  );
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.title) {
    console.log('Usage: node tools/new-slide.js "Title" [--layout ' + LAYOUTS.join('|') + '] [--after slides/NN-x.html]');
    process.exit(args.help ? 0 : 1);
  }
  if (args.layout && !LAYOUTS.includes(args.layout)) throw new Error(`Unknown layout "${args.layout}". Use one of: ${LAYOUTS.join(', ')}`);

  const template = await fsp.readFile(path.join(ROOT, 'templates/slide.html'), 'utf8');
  const rel = await withLock(() => addSlide(args, template));
  console.log(rel);
}

// Picks the next free number, writes the slide file and inserts it into
// deck.json. Runs under the lock, so parallel runs never pick the same number
// or overwrite each other's deck.json entry.
async function addSlide(args, template) {
  const deckPath = path.join(ROOT, 'deck.json');
  const deck = JSON.parse(await fsp.readFile(deckPath, 'utf8'));
  deck.slides ??= [];

  const slidesDir = path.join(ROOT, 'slides');
  await fsp.mkdir(slidesDir, { recursive: true });
  const existing = await fsp.readdir(slidesDir);
  let number = Math.max(0, ...existing.map((f) => Number(f.match(/^(\d+)-/)?.[1] || 0))) + 1;
  const slug = slugify(args.title);

  // Validate the insertion point before creating any file.
  const srcOf = (s) => (typeof s === 'string' ? s : s?.src);
  let insertAt = deck.slides.length;
  if (args.after) {
    const i = deck.slides.findIndex((s) => srcOf(s) === args.after);
    if (i === -1) throw new Error(`--after: ${args.after} is not in deck.json`);
    insertAt = i + 1;
  }

  const html = template
    .replace(/<!--[\s\S]*?-->\s*/, '') // drop the instructions comment
    .replaceAll('{{LAYOUT}}', args.layout ? `layout-${args.layout}` : '')
    // Function replacements: a title containing "$&" or "$'" must be inserted literally.
    .replaceAll('{{TITLE}}', () => escapeHtml(args.title))
    .replaceAll('{{SLUG}}', () => slug)
    .replace('class="slide "', 'class="slide"');
  // 'wx' never overwrites: if the number was taken meanwhile (someone created a
  // file by hand), try the next one.
  let rel;
  for (;; number++) {
    rel = `slides/${String(number).padStart(2, '0')}-${slug}.html`;
    try {
      await fsp.writeFile(path.join(ROOT, rel), html, { flag: 'wx' });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  deck.slides.splice(insertAt, 0, rel);
  const tmp = `${deckPath}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(deck, null, 2) + '\n');
  await fsp.rename(tmp, deckPath);
  return rel;
}

// Runs fn while holding deck.json.lock. A lock older than 10 s is treated as
// left over from a crashed run and removed.
//
// Usage: const rel = await withLock(() => addSlide(args, template));
async function withLock(fn) {
  const lock = path.join(ROOT, 'deck.json.lock');
  const started = Date.now();
  for (;;) {
    try {
      await fsp.writeFile(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const age = Date.now() - (await fsp.stat(lock).then((st) => st.mtimeMs, () => Date.now()));
      if (age > 10_000) {
        await fsp.unlink(lock).catch(() => {});
        continue;
      }
      if (Date.now() - started > 15_000) throw new Error('deck.json is locked by another new-slide.js run (delete deck.json.lock if none is running)');
      await new Promise((resolve) => setTimeout(resolve, 30 + Math.random() * 70));
    }
  }
  try {
    return await fn();
  } finally {
    await fsp.unlink(lock).catch(() => {});
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
