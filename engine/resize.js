// Draggable column splitters for the presenter view.
//
// Put a `.pv-splitter` element between each pair of columns in a CSS grid whose
// columns read `--pv-col-1`, `--pv-col-2`, … (see ui.css). Dragging a splitter
// moves the boundary between its two neighbours; widths are saved per browser.
//
// Usage:
//   <div class="pv-main">
//     <div>A</div> <div class="pv-splitter"></div> <div>B</div> …
//   </div>
//   setupColumnResize(document.querySelector('.pv-main'));
//
// Keys on a focused splitter: ← → move it, Home resets. Double-click resets.

const KEY = 'deck-presenter-columns';
const MIN = 180; // px, smallest a column may get
const STEP = 32; // px per arrow key press

export function setupColumnResize(grid) {
  const splitters = [...grid.querySelectorAll(':scope > .pv-splitter')];
  const panels = [...grid.children].filter((el) => !el.classList.contains('pv-splitter'));
  if (splitters.length !== panels.length - 1) return;

  // Widths are stored as fr values equal to their pixel size, so the layout
  // keeps its proportions when the window is resized.
  const apply = (widths) => widths.forEach((w, i) => grid.style.setProperty(`--pv-col-${i + 1}`, `${w.toFixed(1)}fr`));
  const measure = () => panels.map((p) => p.getBoundingClientRect().width);
  const save = (widths) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(widths));
    } catch {}
  };
  const reset = () => {
    panels.forEach((_, i) => grid.style.removeProperty(`--pv-col-${i + 1}`));
    try {
      localStorage.removeItem(KEY);
    } catch {}
  };

  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(saved) && saved.length === panels.length && saved.every((n) => Number.isFinite(n) && n > 0)) apply(saved);
  } catch {}

  // Widths after moving the boundary right of panel i by dx pixels.
  function moved(base, i, dx) {
    const widths = [...base];
    const pair = widths[i] + widths[i + 1];
    if (pair < 2 * MIN) return widths;
    widths[i] = Math.min(Math.max(widths[i] + dx, MIN), pair - MIN);
    widths[i + 1] = pair - widths[i];
    return widths;
  }

  splitters.forEach((splitter, i) => {
    splitter.setAttribute('role', 'separator');
    splitter.setAttribute('aria-orientation', 'vertical');
    splitter.setAttribute('aria-label', 'Resize columns (double-click to reset)');
    splitter.tabIndex = 0;

    splitter.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      // No focus on click: arrow keys should keep navigating slides afterwards.
      e.preventDefault();
      const startX = e.clientX;
      const base = measure();
      let last = base;
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add('dragging');
      document.body.classList.add('pv-resizing');

      const onMove = (ev) => {
        last = moved(base, i, ev.clientX - startX);
        apply(last);
      };
      const onUp = () => {
        splitter.removeEventListener('pointermove', onMove);
        splitter.removeEventListener('pointerup', onUp);
        splitter.removeEventListener('pointercancel', onUp);
        splitter.classList.remove('dragging');
        document.body.classList.remove('pv-resizing');
        if (last !== base) save(last);
      };
      splitter.addEventListener('pointermove', onMove);
      splitter.addEventListener('pointerup', onUp);
      splitter.addEventListener('pointercancel', onUp);
    });

    splitter.addEventListener('dblclick', reset);

    splitter.addEventListener('keydown', (e) => {
      const dx = { ArrowLeft: -STEP, ArrowRight: STEP }[e.key];
      if (e.key === 'Home') reset();
      else if (dx) {
        const widths = moved(measure(), i, dx);
        apply(widths);
        save(widths);
      } else return;
      // Keep the presenter's slide navigation from also handling the key.
      e.preventDefault();
      e.stopPropagation();
    });
  });
}
