// A Stage renders the whole deck into a fixed-size canvas (e.g. 1920×1080)
// and scales it to fit its viewport element. Only the active slide is shown.
//
// Usage:
//   const stage = new Stage(document.querySelector('#stage'), deck, { runScripts: true });
//   stage.show(2, 0);                         // third slide, no steps revealed
//   stage.addEventListener('layout', ...)     // fired after resize or slide change
//
// Slides receive DOM events when they change: 'slideenter', 'slideleave',
// and 'slidestep' (detail: { step }), dispatched on the <section>.

export class Stage extends EventTarget {
  constructor(viewport, deck, { runScripts = false } = {}) {
    super();
    this.viewport = viewport;
    this.deck = deck;
    this.index = -1;
    this.step = 0;
    this.scale = 1;

    viewport.classList.add('stage');
    viewport.replaceChildren();
    this.canvas = document.createElement('div');
    this.canvas.className = 'deck-canvas';
    this.overlay = document.createElement('div');
    this.overlay.className = 'stage-overlay';

    this.sections = deck.slides.map((slide) => {
      const section = buildSlide(slide, deck, { keepScripts: runScripts });
      this.canvas.append(section);
      return section;
    });
    this.canvas.append(this.overlay);
    viewport.append(this.canvas);

    if (runScripts) this.sections.forEach(activateScripts);

    this.resizeObserver = new ResizeObserver(() => this.fit());
    this.resizeObserver.observe(viewport);
    this.fit();
  }

  fit() {
    const { width, height } = this.deck.size;
    const box = this.viewport.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const scale = Math.min(box.width / width, box.height / height);
    const dx = (box.width - width * scale) / 2;
    const dy = (box.height - height * scale) / 2;
    this.scale = scale;
    this.canvas.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    this.dispatchEvent(new Event('layout'));
  }

  stepCount(index) {
    return this.sections[index] ? stepLevels(this.sections[index]).levels.length : 0;
  }

  // index < 0 or beyond the deck shows an empty stage (used for "end of deck").
  show(index, step = 0) {
    const previous = this.sections[this.index];
    const next = this.sections[index] || null;
    if (previous && previous !== next) {
      previous.classList.remove('active');
      previous.dispatchEvent(new CustomEvent('slideleave'));
    }
    this.index = next ? index : -1;
    this.step = step;
    if (next) {
      const entering = !next.classList.contains('active');
      next.classList.add('active');
      applySteps(next, step);
      next.dispatchEvent(new CustomEvent(entering ? 'slideenter' : 'slidestep', { detail: { step } }));
    }
    this.dispatchEvent(new Event('layout'));
  }

  get activeSection() {
    return this.sections[this.index] || null;
  }

  // Rectangle of an element in slide (canvas) coordinates.
  rectOf(el) {
    const canvasBox = this.canvas.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const s = this.scale || 1;
    return {
      x: (box.left - canvasBox.left) / s,
      y: (box.top - canvasBox.top) / s,
      width: box.width / s,
      height: box.height / s,
    };
  }

  // Converts a viewport point (e.g. a mouse event) to slide coordinates.
  pointToSlide(clientX, clientY) {
    const canvasBox = this.canvas.getBoundingClientRect();
    const s = this.scale || 1;
    return { x: (clientX - canvasBox.left) / s, y: (clientY - canvasBox.top) / s };
  }
}

let cloneCounter = 0;

// Clones a slide template and adds the brand chrome (logo, footer, number).
// keepScripts marks the primary copy of a slide. Secondary copies (previews,
// overview) drop scripts and rename internally referenced ids, so SVG
// url(#gradient) / href="#symbol" keep pointing at their own copy.
// They also drop <style> blocks: a <style> applies to the whole page, so the
// primary copy's styles already cover the copies, and a copy whose rewritten
// url(#…) rules came later would override the live slide's.
export function buildSlide(slide, deck, { keepScripts = false } = {}) {
  const section = slide.template.cloneNode(true);
  section.dataset.index = String(slide.index);
  if (!keepScripts) {
    section.querySelectorAll('script, style').forEach((s) => s.remove());
    isolateReferencedIds(section, `c${++cloneCounter}-`);
  }

  if (section.dataset.chrome !== 'none') {
    const { logo, footer, slideNumbers } = deck.branding;
    const chrome = document.createElement('div');
    chrome.className = 'slide-chrome';
    chrome.setAttribute('aria-hidden', 'true');
    if (logo) {
      const img = document.createElement('img');
      img.className = 'slide-logo';
      img.src = logo;
      img.alt = '';
      chrome.append(img);
    }
    if (footer) {
      const span = document.createElement('span');
      span.className = 'slide-footer';
      span.textContent = footer;
      chrome.append(span);
    }
    if (slideNumbers) {
      const span = document.createElement('span');
      span.className = 'slide-number';
      span.textContent = String(slide.index + 1);
      chrome.append(span);
    }
    section.append(chrome);
  }
  return section;
}

// Steps: each .step gets a click number. data-step="N" sets it explicitly
// (several elements with the same N appear together); unnumbered steps are
// numbered 1, 2, 3… in document order.
//   <li class="step">A</li> <li class="step">B</li>                → A on click 1, B on click 2
//   <li class="step" data-step="2">A</li> <li class="step">B</li>  → B on click 1, A on click 2
function stepLevels(section) {
  let auto = 0;
  const entries = [...section.querySelectorAll('.step')].map((el) => {
    const n = Number.parseInt(el.dataset.step, 10);
    return { el, n: n > 0 ? n : ++auto };
  });
  const levels = [...new Set(entries.map((e) => e.n))].sort((a, b) => a - b);
  return { entries, levels };
}

function applySteps(section, step) {
  const { entries, levels } = stepLevels(section);
  const upTo = step > 0 ? levels[Math.min(step, levels.length) - 1] : 0;
  for (const { el, n } of entries) el.classList.toggle('step-visible', n <= upTo);
}

const URL_REF = /url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g;

function isolateReferencedIds(section, prefix) {
  const ids = new Set([...section.querySelectorAll('[id]')].map((el) => el.id));
  if (!ids.size) return;
  const nodes = [section, ...section.querySelectorAll('*')];
  const isHref = (name) => name === 'href' || name === 'xlink:href';

  const referenced = new Set();
  for (const node of nodes) {
    for (const attr of node.attributes) {
      for (const m of attr.value.matchAll(URL_REF)) if (ids.has(m[2])) referenced.add(m[2]);
      if (isHref(attr.name) && attr.value.startsWith('#') && ids.has(attr.value.slice(1))) referenced.add(attr.value.slice(1));
    }
  }
  if (!referenced.size) return;

  const fixUrls = (text) => text.replace(URL_REF, (all, q, id) => (referenced.has(id) ? `url(${q}#${prefix}${id}${q})` : all));
  for (const node of nodes) {
    if (referenced.has(node.id)) node.id = prefix + node.id;
    for (const attr of [...node.attributes]) {
      if (attr.name === 'id') continue;
      let value = fixUrls(attr.value);
      if (isHref(attr.name) && value.startsWith('#') && referenced.has(value.slice(1))) value = `#${prefix}${value.slice(1)}`;
      // Set the Attr itself: setAttribute('xlink:href') could create a second,
      // namespace-less attribute that SVG ignores.
      if (value !== attr.value) attr.value = value;
    }
  }
}

// Scripts inserted via innerHTML/cloneNode never run, so recreate them.
function activateScripts(section) {
  for (const old of section.querySelectorAll('script')) {
    const script = document.createElement('script');
    for (const attr of old.attributes) script.setAttribute(attr.name, attr.value);
    script.textContent = old.textContent;
    old.replaceWith(script);
  }
}
