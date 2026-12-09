#!/usr/bin/env node
// Creates a slide file from templates/slide.html and registers it in deck.json.
//
// Usage:
//   node tools/new-slide.js "Market overview"
//   node tools/new-slide.js "Q&A" --layout statement
//   node tools/new-slide.js "Pricing" --after slides/04-results.html
//
// Prints the path of the new file.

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
      .replace(/[̀-ͯ]/g, '')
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

  const deckPath = path.join(ROOT, 'deck.json');
  const deck = JSON.parse(await fsp.readFile(deckPath, 'utf8'));
  deck.slides ??= [];

  const slidesDir = path.join(ROOT, 'slides');
  await fsp.mkdir(slidesDir, { recursive: true });
  const existing = await fsp.readdir(slidesDir);
  const maxNumber = Math.max(0, ...existing.map((f) => Number(f.match(/^(\d+)-/)?.[1] || 0)));
  const number = String(maxNumber + 1).padStart(2, '0');
  const slug = slugify(args.title);
  const rel = `slides/${number}-${slug}.html`;
  const file = path.join(ROOT, rel);

  // Validate the insertion point before creating any file.
  const srcOf = (s) => (typeof s === 'string' ? s : s?.src);
  let insertAt = deck.slides.length;
  if (args.after) {
    const i = deck.slides.findIndex((s) => srcOf(s) === args.after);
    if (i === -1) throw new Error(`--after: ${args.after} is not in deck.json`);
    insertAt = i + 1;
  }

  const template = await fsp.readFile(path.join(ROOT, 'templates/slide.html'), 'utf8');
  const html = template
    .replace(/<!--[\s\S]*?-->\s*/, '') // drop the instructions comment
    .replaceAll('{{LAYOUT}}', args.layout ? `layout-${args.layout}` : '')
    // Function replacements: a title containing "$&" or "$'" must be inserted literally.
    .replaceAll('{{TITLE}}', () => escapeHtml(args.title))
    .replaceAll('{{SLUG}}', () => slug)
    .replace('class="slide "', 'class="slide"');
  await fsp.writeFile(file, html, { flag: 'wx' });
  deck.slides.splice(insertAt, 0, rel);
  await fsp.writeFile(deckPath, JSON.stringify(deck, null, 2) + '\n');
  console.log(rel);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
