// Navigation state ({ index, step }) shared between windows.
//
// The audience view and the presenter view each own a Navigator. Every move is
// broadcast over a BroadcastChannel so both windows stay in sync.
//
// Usage:
//   const nav = new Navigator(deck.slides.length, (i) => stage.stepCount(i));
//   nav.addEventListener('change', () => stage.show(nav.index, nav.step));
//   nav.next();

// Scoped to the deck's folder so different decks on one origin don't sync.
const CHANNEL = `deck-sync:${location.pathname.replace(/[^/]*$/, '')}`;

export class Navigator extends EventTarget {
  constructor(total, stepCount, { useHash = true } = {}) {
    super();
    this.total = total;
    this.stepCount = stepCount;
    this.useHash = useHash;
    this.index = 0;
    this.step = 0;

    if (useHash) {
      const fromHash = parseHash();
      if (fromHash != null) this.index = clamp(fromHash, 0, total - 1);
      window.addEventListener('hashchange', () => {
        const i = parseHash();
        if (i != null && i !== this.index) this.goto(i, 0);
      });
    }

    this.channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null;
    if (this.channel) {
      this.channel.onmessage = ({ data }) => {
        if (data?.type === 'state') this.goto(data.index, data.step, { broadcast: false, sync: Boolean(data.sync) });
        if (data?.type === 'hello') this.broadcast({ sync: true });
      };
      // Ask other open windows where they are, so a newly opened view joins in.
      this.channel.postMessage({ type: 'hello' });
    }
  }

  // The 'change' event's detail.sync is true when a newly opened window is
  // only catching up with the others (not a real move by the presenter).
  goto(index, step = 0, { broadcast = true, sync = false } = {}) {
    if (!Number.isFinite(index) || this.total === 0) return;
    index = clamp(Math.trunc(index), 0, this.total - 1);
    step = clamp(Math.trunc(step) || 0, 0, this.stepCount(index));
    if (index === this.index && step === this.step) return;
    this.index = index;
    this.step = step;
    if (this.useHash) history.replaceState(null, '', `#/${index + 1}`);
    this.dispatchEvent(new CustomEvent('change', { detail: { sync } }));
    if (broadcast) this.broadcast();
  }

  next() {
    if (this.step < this.stepCount(this.index)) this.goto(this.index, this.step + 1);
    else if (this.index < this.total - 1) this.goto(this.index + 1, 0);
  }

  prev() {
    if (this.step > 0) this.goto(this.index, this.step - 1);
    else if (this.index > 0) this.goto(this.index - 1, this.stepCount(this.index - 1));
  }

  // What comes after the current state (used for the "next" preview).
  peekNext() {
    if (this.step < this.stepCount(this.index)) return { index: this.index, step: this.step + 1 };
    if (this.index < this.total - 1) return { index: this.index + 1, step: 0 };
    return null;
  }

  broadcast({ sync = false } = {}) {
    this.channel?.postMessage({ type: 'state', index: this.index, step: this.step, sync });
  }
}

function parseHash() {
  const m = location.hash.match(/^#\/(\d+)/);
  return m ? Number(m[1]) - 1 : null;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}
