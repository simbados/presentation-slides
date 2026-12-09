// Grid of slide thumbnails. Click (or arrow keys + Enter) to jump to a slide.
//
// Usage:
//   const overview = new Overview(deck, (index) => nav.goto(index));
//   overview.open(currentIndex);

import { buildSlide } from './stage.js';

export class Overview {
  constructor(deck, onSelect) {
    this.deck = deck;
    this.onSelect = onSelect;
    this.isOpen = false;
    this.focusIndex = 0;

    this.root = document.createElement('div');
    this.root.className = 'overview';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Slide overview');
    this.grid = document.createElement('div');
    this.grid.className = 'overview-grid';
    this.root.append(this.grid);
    document.body.append(this.root);

    this.resizeObserver = new ResizeObserver(() => this.updateScale());
    this.resizeObserver.observe(this.grid);
  }

  build() {
    if (this.thumbs) return;
    const { width, height } = this.deck.size;
    this.thumbs = this.deck.slides.map((slide, index) => {
      const thumb = document.createElement('button');
      thumb.type = 'button';
      thumb.className = 'overview-thumb';
      thumb.style.aspectRatio = `${width} / ${height}`;
      thumb.title = slide.title;
      const canvas = document.createElement('div');
      canvas.className = 'overview-canvas';
      const section = buildSlide(slide, this.deck);
      section.classList.add('active', 'show-all-steps');
      canvas.append(section);
      const label = document.createElement('span');
      label.className = 'overview-label';
      label.textContent = `${index + 1}. ${slide.title}`;
      thumb.append(canvas, label);
      thumb.addEventListener('click', () => this.choose(index));
      // Keep keyboard state in sync when focus moves with Tab or the mouse.
      thumb.addEventListener('focus', () => {
        this.focusIndex = index;
        this.thumbs?.forEach((t, i) => t.classList.toggle('current', i === index));
      });
      this.grid.append(thumb);
      return thumb;
    });
    this.updateScale();
  }

  updateScale() {
    const first = this.thumbs?.[0];
    if (!first || !first.clientWidth) return;
    this.grid.style.setProperty('--thumb-scale', String(first.clientWidth / this.deck.size.width));
  }

  open(index) {
    this.build();
    this.isOpen = true;
    this.root.hidden = false;
    this.updateScale();
    this.focus(index);
  }

  close() {
    this.isOpen = false;
    this.root.hidden = true;
  }

  focus(index) {
    if (!this.thumbs?.length) return;
    this.focusIndex = Math.max(0, Math.min(this.thumbs.length - 1, index));
    this.thumbs.forEach((t, i) => t.classList.toggle('current', i === this.focusIndex));
    this.thumbs[this.focusIndex].focus({ preventScroll: true });
    this.thumbs[this.focusIndex].scrollIntoView({ block: 'nearest' });
  }

  choose(index) {
    this.close();
    this.onSelect(index);
  }

  // Returns true if the key was handled.
  handleKey(e) {
    if (!this.isOpen) return false;
    const columns = getComputedStyle(this.grid).gridTemplateColumns.split(' ').length || 1;
    const moves = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns };
    if (e.key in moves) this.focus(this.focusIndex + moves[e.key]);
    else if (e.key === 'Enter' || e.key === ' ') this.choose(this.focusIndex);
    else if (e.key === 'Escape' || e.key === 'o' || e.key === 'O') this.close();
    else return false;
    return true;
  }
}
