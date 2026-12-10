// Loads deck.json and every slide fragment it lists.
//
// A loaded deck looks like:
//   {
//     title: 'Q3 Review',
//     size: { width: 1920, height: 1080 },
//     branding: { logo: 'theme/logo.svg', footer: 'ACME', slideNumbers: true },
//     slides: [{ src: 'slides/01-title.html', index: 0, title, template, notes, agentComments }]
//   }
//
// Usage:
//   const deck = await loadDeck('deck.json');

const DEFAULTS = {
  title: 'Presentation',
  size: { width: 1920, height: 1080 },
  theme: [],
  branding: { logo: null, footer: '', slideNumbers: true },
};

import { findCommentAsides } from './comment-source.js';
export async function loadDeck(manifestUrl = 'deck.json') {
  let res;
  try {
    res = await fetch(manifestUrl, { cache: 'no-store' });
  } catch (err) {
    throw new Error(`Could not fetch ${manifestUrl}. Start the server with "node serve.js" (opening the file directly does not work).`);
  }
  if (!res.ok) throw new Error(`Could not load ${manifestUrl} (HTTP ${res.status}).`);
  let manifest;
  try {
    manifest = await res.json();
  } catch (err) {
    throw new Error(`${manifestUrl} is not valid JSON: ${err.message}`);
  }

  const deck = normalizeManifest(manifest);
  document.title = deck.title;
  applySize(deck.size);
  await applyTheme(deck.theme);

  const entries = deck.slides.filter((s) => !s.hidden);
  deck.slides = await Promise.all(entries.map((entry, index) => loadSlide(entry.src, index)));
  return deck;
}

function normalizeManifest(m) {
  const size = { ...DEFAULTS.size, ...(m.size || {}) };
  const theme = [].concat(m.theme || []).filter((t) => typeof t === 'string');
  const branding = { ...DEFAULTS.branding, ...(m.branding || {}) };
  const slides = (Array.isArray(m.slides) ? m.slides : [])
    .map((s) => (typeof s === 'string' ? { src: s } : s))
    .filter((s) => s && typeof s.src === 'string');
  return { title: m.title || DEFAULTS.title, size, theme, branding, slides };
}

function applySize({ width, height }) {
  const root = document.documentElement.style;
  root.setProperty('--slide-w', `${width}px`);
  root.setProperty('--slide-h', `${height}px`);
  // @page cannot read CSS variables, so print size is injected here.
  const style = document.createElement('style');
  style.textContent = `@page { size: ${width}px ${height}px; margin: 0; }`;
  document.head.append(style);
}

function applyTheme(hrefs) {
  return Promise.all(
    hrefs.map(
      (href) =>
        new Promise((resolve) => {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = href;
          link.onload = resolve;
          link.onerror = () => {
            console.warn(`Theme stylesheet failed to load: ${href}`);
            resolve();
          };
          document.head.append(link);
        }),
    ),
  );
}

async function loadSlide(src, index) {
  let html;
  try {
    const res = await fetch(src, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  } catch (err) {
    return errorSlide(src, index, `Could not load ${src}: ${err.message}`);
  }
  return parseSlide(html, src, index);
}

// Turns a slide fragment into a reusable template.
// - <aside class="notes">   → speaker notes (presenter view only)
// - <aside class="comment"> → agent-written presenter comments, optionally
//                             anchored with data-for="<css selector>"
export function parseSlide(html, src, index) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const content = tpl.content;

  let section = content.querySelector('section.slide');
  if (!section) {
    section = document.createElement('section');
    section.className = 'slide';
    section.append(...content.childNodes);
  } else {
    // Keep slide-level <style>/<link> tags written next to the section.
    for (const node of [...content.children]) {
      if (node !== section && (node.localName === 'style' || node.localName === 'link')) section.prepend(node);
    }
  }

  const notes = [...section.querySelectorAll('aside.notes')]
    .map((n) => {
      n.remove();
      return n.innerHTML.trim();
    })
    .filter(Boolean)
    .join('\n');

  // `raw` is the comment's exact source text; the server needs it to edit the
  // file safely. If the DOM and the source scan disagree (unusual markup), the
  // comments stay read-only rather than risk editing the wrong one.
  const nodes = [...section.querySelectorAll('aside.comment')];
  const sources = findCommentAsides(html);
  const editable = sources.length === nodes.length;
  const agentComments = nodes.map((node, i) => {
    node.remove();
    const selector = node.dataset.for?.trim();
    return {
      id: `agent:${src}:${i}`,
      source: 'agent',
      slide: src,
      index: i,
      raw: editable ? sources[i].inner : null,
      anchor: selector ? { selector } : null,
      html: node.innerHTML.trim(),
    };
  });

  section.dataset.slide = src;
  const title = section.dataset.title || section.querySelector('h1, h2, h3')?.textContent.trim() || src;

  return { src, index, title, template: section, notes, agentComments };
}

// Re-reads the agent comments of the given slide files after the presenter
// edited one (the slides themselves did not change, so nothing is re-rendered).
//
// Usage: await refreshAgentComments(deck, ['slides/02-workflow.html']);
export async function refreshAgentComments(deck, files) {
  await Promise.all(
    deck.slides
      .filter((slide) => files.includes(slide.src))
      .map(async (slide) => {
        try {
          const res = await fetch(slide.src, { cache: 'no-store' });
          if (!res.ok) return;
          slide.agentComments = parseSlide(await res.text(), slide.src, slide.index).agentComments;
        } catch {}
      }),
  );
}

function errorSlide(src, index, message) {
  const section = document.createElement('section');
  section.className = 'slide layout-error';
  section.dataset.slide = src;
  const h2 = document.createElement('h2');
  h2.textContent = 'Slide failed to load';
  const p = document.createElement('p');
  p.textContent = message;
  section.append(h2, p);
  return { src, index, title: `⚠ ${src}`, template: section, notes: '', agentComments: [] };
}
