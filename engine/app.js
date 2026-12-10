// Audience view (index.html): the slides as the audience sees them.
// Comments are hidden by default; press C to show them while rehearsing.

import { loadDeck, refreshAgentComments } from './deck.js';
import { Stage } from './stage.js';
import { Navigator } from './nav.js';
import { CommentStore, CommentLayer } from './comments.js';
import { Overview } from './overview.js';
import { connectLive } from './live.js';
import { isTyping, showFatal, toast } from './ui.js';

const SHORTCUTS = [
  ['→ ↓ Space PgDn', 'Next step / slide'],
  ['← ↑ PgUp', 'Previous step / slide'],
  ['Home / End', 'First / last slide'],
  ['O', 'Overview of all slides'],
  ['P', 'Open presenter view'],
  ['C', 'Show / hide comments'],
  ['F', 'Fullscreen'],
  ['B or .', 'Black screen'],
  ['?', 'This help'],
];

async function main() {
  let deck;
  try {
    deck = await loadDeck('deck.json');
  } catch (err) {
    return showFatal(err);
  }
  if (!deck.slides.length) return showFatal(new Error('deck.json lists no slides. Add slide files to its "slides" array.'));

  const stage = new Stage(document.getElementById('stage'), deck, { runScripts: true });
  const nav = new Navigator(deck.slides.length, (i) => stage.stepCount(i));
  stage.show(nav.index, nav.step);
  nav.addEventListener('change', () => stage.show(nav.index, nav.step));

  const store = new CommentStore();
  const comments = new CommentLayer({ stage, deck, store, panel: document.getElementById('comments-panel') });
  store.load();
  connectLive({
    onComments: () => store.load(),
    onSlideComments: (files) => refreshAgentComments(deck, files).then(() => comments.render()),
  });

  const overview = new Overview(deck, (i) => nav.goto(i, 0));
  const help = buildHelp();

  window.addEventListener('keydown', (e) => {
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!help.hidden) {
      if (e.key === 'Escape' || e.key === '?') {
        help.hidden = true;
        e.preventDefault();
      }
      return;
    }
    if (overview.isOpen) {
      // The overview is modal: its own keys work and nothing navigates behind it.
      // Other keys keep their browser behavior (F5, F11, scrolling, Tab).
      if (overview.handleKey(e)) e.preventDefault();
      return;
    }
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
      case 'o':
      case 'O':
        overview.open(nav.index);
        break;
      case 'p':
      case 'P':
        openPresenter();
        break;
      case 'c':
      case 'C':
        comments.toggle();
        break;
      case 'f':
      case 'F':
        toggleFullscreen();
        break;
      case 'b':
      case 'B':
      case '.':
        document.body.classList.toggle('blackout');
        break;
      case '?':
        help.hidden = false;
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  setupSwipe(stage.viewport, nav);
  if (!sessionStorageGet('hint-shown')) {
    toast('Press ? for shortcuts · P for presenter view · C for comments');
    sessionStorageSet('hint-shown', '1');
  }
}

let presenterWindow = null;
function openPresenter() {
  // Re-opening a named window would reload it and reset its timer, so just focus it.
  if (presenterWindow && !presenterWindow.closed) return presenterWindow.focus();
  presenterWindow = window.open(`presenter.html${location.hash}`, 'deck-presenter', 'width=1280,height=800');
  if (!presenterWindow) toast('Pop-up blocked: allow pop-ups or open presenter.html manually.');
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

function setupSwipe(target, nav) {
  let start = null;
  target.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') start = { x: e.clientX, y: e.clientY };
  });
  target.addEventListener('pointerup', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    start = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? nav.next() : nav.prev());
  });
}

function buildHelp() {
  const help = document.createElement('div');
  help.className = 'help-overlay';
  help.hidden = true;
  const box = document.createElement('div');
  box.className = 'help-box';
  const h = document.createElement('h2');
  h.textContent = 'Keyboard shortcuts';
  const dl = document.createElement('dl');
  for (const [keys, label] of SHORTCUTS) {
    const dt = document.createElement('dt');
    dt.textContent = keys;
    const dd = document.createElement('dd');
    dd.textContent = label;
    dl.append(dt, dd);
  }
  box.append(h, dl);
  help.append(box);
  help.addEventListener('click', () => (help.hidden = true));
  document.body.append(help);
  return help;
}

function sessionStorageGet(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function sessionStorageSet(key, value) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* storage unavailable: hint just shows again */
  }
}

main();
