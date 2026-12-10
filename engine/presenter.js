// Presenter view (presenter.html): current slide with comment markers,
// next-step preview, speaker notes, comments, clock and timer.
// Stays in sync with the audience window via BroadcastChannel.

import { loadDeck, refreshAgentComments } from './deck.js';
import { Stage } from './stage.js';
import { Navigator } from './nav.js';
import { CommentStore, CommentLayer } from './comments.js';
import { connectLive } from './live.js';
import { isTyping, showFatal } from './ui.js';
import { setupColumnResize } from './resize.js';

async function main() {
  let deck;
  try {
    deck = await loadDeck('deck.json');
  } catch (err) {
    return showFatal(err);
  }
  if (!deck.slides.length) return showFatal(new Error('deck.json lists no slides.'));
  document.title = `Presenter · ${deck.title}`;
  const $ = (id) => document.getElementById(id);

  const current = new Stage($('pv-current'), deck, { runScripts: true });
  // The preview box takes the deck's own aspect ratio (not always 16:9).
  $('pv-next').style.aspectRatio = `${deck.size.width} / ${deck.size.height}`;
  const preview = new Stage($('pv-next'), deck);
  const nav = new Navigator(deck.slides.length, (i) => current.stepCount(i));

  const store = new CommentStore();
  const comments = new CommentLayer({ stage: current, deck, store, panel: $('pv-comments') });
  comments.setVisible(true);
  store.load();
  connectLive({
    onComments: () => store.load(),
    onSlideComments: (files) => refreshAgentComments(deck, files).then(() => comments.render()),
  });

  const timer = createTimer($('pv-timer'), $('pv-timer-toggle'), $('pv-timer-reset'));

  function render() {
    current.show(nav.index, nav.step);
    const next = nav.peekNext();
    if (next) preview.show(next.index, next.step);
    else preview.show(-1);
    $('pv-next-label').textContent = !next
      ? 'End of deck'
      : next.index === nav.index
        ? `Next: step ${next.step} of ${current.stepCount(nav.index)}`
        : `Next: ${next.index + 1}. ${deck.slides[next.index].title}`;

    const slide = deck.slides[nav.index];
    const steps = current.stepCount(nav.index);
    $('pv-position').textContent = `${nav.index + 1} / ${deck.slides.length}${steps ? ` · step ${nav.step}/${steps}` : ''}`;
    $('pv-slide-title').textContent = slide.title;
    const notes = $('pv-notes');
    if (slide.notes) notes.innerHTML = slide.notes; // trusted: from the deck's own slide files
    else notes.textContent = 'No speaker notes for this slide.';
    notes.classList.toggle('empty', !slide.notes);
    renderSteps($('pv-steps'), steps, nav.step, nav.index < deck.slides.length - 1 ? nav.index + 2 : null);
  }

  render();
  nav.addEventListener('change', (e) => {
    if (!e.detail?.sync) timer.autoStart();
    render();
  });

  setupColumnResize(document.querySelector('.pv-main'));

  $('pv-prev').addEventListener('click', () => nav.prev());
  $('pv-next-btn').addEventListener('click', () => nav.next());

  window.addEventListener('keydown', (e) => {
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown':
      case ' ':
        nav.next();
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp':
        nav.prev();
        break;
      case 'Home':
        nav.goto(0);
        break;
      case 'End':
        nav.goto(deck.slides.length - 1);
        break;
      case 't':
      case 'T':
        timer.toggle();
        break;
      case 'r':
      case 'R':
        timer.reset();
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  const paintClock = () => {
    $('pv-clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  paintClock();
  setInterval(paintClock, 1000);
}

// Elapsed-time timer. Starts automatically on the first slide change.
function createTimer(display, toggleBtn, resetBtn) {
  let elapsed = 0;
  let startedAt = null;
  let touched = false;

  const now = () => elapsed + (startedAt ? Date.now() - startedAt : 0);
  const paint = () => {
    const total = Math.floor(now() / 1000);
    const h = Math.floor(total / 3600);
    const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const s = String(total % 60).padStart(2, '0');
    display.textContent = h ? `${h}:${m}:${s}` : `${m}:${s}`;
    toggleBtn.textContent = startedAt ? 'Pause' : 'Start';
  };
  const api = {
    toggle() {
      touched = true;
      if (startedAt) {
        elapsed = now();
        startedAt = null;
      } else startedAt = Date.now();
      paint();
    },
    reset() {
      touched = true;
      elapsed = 0;
      startedAt = startedAt ? Date.now() : null;
      paint();
    },
    autoStart() {
      if (!touched && !startedAt) {
        touched = true;
        startedAt = Date.now();
        paint();
      }
    },
  };
  toggleBtn.addEventListener('click', api.toggle);
  resetBtn.addEventListener('click', api.reset);
  setInterval(paint, 500);
  paint();
  return api;
}

// Step indicator at the bottom of the middle column: one segment per click on
// this slide, so the presenter sees how many reveals are left.
//
// Usage: renderSteps(box, 5, 2, 3) → ■■□□□ "2 of 5 shown · next click reveals step 3"
function renderSteps(box, total, shown, nextSlideNumber) {
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const done = total > 0 && shown >= total;
  box.classList.toggle('none', total === 0);
  box.classList.toggle('done', done);

  const head = make('div', 'pv-steps-head');
  head.append(make('span', 'pv-label', 'Steps'), make('span', 'pv-steps-count', total ? `${shown} of ${total} shown` : 'none'));

  const bar = make('div', 'pv-steps-bar');
  for (let i = 1; i <= total; i++) {
    const state = i <= shown ? 'shown' : i === shown + 1 ? 'next' : 'pending';
    bar.append(make('span', `pv-step ${state}`));
  }

  const after = nextSlideNumber ? `next click goes to slide ${nextSlideNumber}` : 'end of deck';
  const hint = !total
    ? `No steps on this slide · ${after}`
    : done
      ? `All shown · ${after}`
      : `Next click reveals step ${shown + 1} · ${total - shown} left`;

  box.replaceChildren(head, ...(total ? [bar] : []), make('div', 'pv-steps-hint', hint));
}

main();
