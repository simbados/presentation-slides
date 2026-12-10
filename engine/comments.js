// Presenter comments: context for the person giving the talk.
//
// Two sources are merged per slide:
//   - agent comments:     <aside class="comment" data-for="#chart">…</aside> in the slide file
//                         (editing one in the UI makes serve.js rewrite that <aside>)
//   - presenter comments: added in the browser and stored in comments.json by serve.js
//
// Double-click a comment's text (or press Edit) to edit it.
//
// A comment anchor is { selector?, x?, y?, label? }:
//   selector → CSS selector resolved inside the slide <section> (preferred)
//   x, y     → fallback position as a fraction (0..1) of the slide size
//   no anchor (null) → the comment is about the whole slide
//
// Usage:
//   const store = new CommentStore();
//   await store.load();
//   const layer = new CommentLayer({ stage, deck, store, panel: document.querySelector('#panel') });
//   layer.setVisible(true);

import { isSafeHref } from './comment-source.js';
import { refreshAgentComments } from './deck.js';

const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'dfn', 'em', 'i', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr', 'tspan']);

export class CommentStore extends EventTarget {
  constructor(endpoint = 'api/comments') {
    super();
    this.endpoint = endpoint;
    this.comments = [];
    this.available = false;
  }

  async load() {
    try {
      const res = await fetch(this.endpoint, { cache: 'no-store' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      const data = await res.json();
      this.comments = Array.isArray(data.comments) ? data.comments : [];
      this.available = true;
      this.error = null;
    } catch (err) {
      this.available = false;
      this.error = `Comments unavailable (${err.message}). Run "node serve.js" to load and save comments.`;
    }
    this.emit();
  }

  forSlide(src) {
    return this.comments.filter((c) => c.slide === src).map((c) => ({ ...c, source: 'presenter' }));
  }

  async add({ slide, anchor, text }) {
    const comment = await this.request('POST', this.endpoint, { slide, anchor, text });
    if (!this.comments.some((c) => c.id === comment.id)) this.comments.push(comment);
    this.emit();
    return comment;
  }

  async update(id, patch) {
    const comment = await this.request('PATCH', `${this.endpoint}/${encodeURIComponent(id)}`, patch);
    this.comments = this.comments.map((c) => (c.id === id ? comment : c));
    this.emit();
    return comment;
  }

  async remove(id) {
    await this.request('DELETE', `${this.endpoint}/${encodeURIComponent(id)}`);
    this.comments = this.comments.filter((c) => c.id !== id);
    this.emit();
  }

  // Agent comments live in slide files; the server rewrites the <aside>.
  async updateAgent(comment, html) {
    await this.request('PATCH', 'api/agent-comments', { slide: comment.slide, index: comment.index, expected: comment.raw, html });
  }

  async removeAgent(comment) {
    await this.request('DELETE', 'api/agent-comments', { slide: comment.slide, index: comment.index, expected: comment.raw });
  }

  async request(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  emit() {
    this.dispatchEvent(new Event('change'));
  }
}

// ---------------------------------------------------------------------------
// Anchors
// ---------------------------------------------------------------------------

// Builds a selector for `el` relative to the slide `root`.
//   <h2 id="kpi">          → '#kpi'
//   <div data-anchor="x">  → '[data-anchor="x"]'
//   otherwise              → ':scope > div:nth-child(2) > ul:nth-child(1) > li:nth-child(3)'
export function selectorFor(el, root) {
  if (!el || el === root) return null;
  const own = stableSelector(el);
  if (own) return own;
  const parts = [];
  let node = el;
  while (node && node !== root) {
    const stable = stableSelector(node);
    if (stable) {
      parts.unshift(stable);
      return parts.join(' > ');
    }
    const index = [...node.parentElement.children].indexOf(node) + 1;
    parts.unshift(`${node.localName}:nth-child(${index})`);
    node = node.parentElement;
  }
  return `:scope > ${parts.join(' > ')}`;
}

function stableSelector(el) {
  if (el.id) return `#${CSS.escape(el.id)}`;
  if (el.dataset?.anchor) return `[data-anchor="${CSS.escape(el.dataset.anchor)}"]`;
  return null;
}

export function resolveAnchor(section, anchor) {
  if (!anchor?.selector) return null;
  try {
    return section.querySelector(anchor.selector);
  } catch {
    return null;
  }
}

// Short human label for an element, e.g. 'h2 “Revenue grew 40%”'.
export function describeElement(el) {
  const text = (el.getAttribute('aria-label') || el.alt || el.textContent || '').replace(/\s+/g, ' ').trim();
  const short = text.length > 40 ? `${text.slice(0, 40)}…` : text;
  return short ? `${el.localName} “${short}”` : el.localName;
}

// ---------------------------------------------------------------------------
// Markers + panel
// ---------------------------------------------------------------------------

export class CommentLayer {
  constructor({ stage, deck, store, panel, editable = true }) {
    this.stage = stage;
    this.deck = deck;
    this.store = store;
    this.panel = panel;
    this.editable = editable;
    this.visible = false;
    this.picking = false;
    this.draft = null; // { anchor } while composing a new comment
    this.editingId = null;
    this.selectedId = null;
    // Editors being saved, by owner ('draft' or a comment id). Kept here, not in
    // the editor, because the panel can be rebuilt while a save is in flight.
    this.saving = new Set();

    this.markers = document.createElement('div');
    this.markers.className = 'comment-markers';
    this.highlight = document.createElement('div');
    this.highlight.className = 'comment-highlight';
    this.highlight.hidden = true;
    stage.overlay.append(this.markers, this.highlight);

    this.lastIndex = stage.index;
    stage.addEventListener('layout', () => {
      if (stage.index !== this.lastIndex) {
        // Slide changed: drop per-slide UI state.
        this.lastIndex = stage.index;
        this.stopPick();
        this.draft = null;
        this.editingId = null;
        this.selectedId = null;
        this.render();
      } else {
        // Same slide, e.g. a step was revealed: markers move and labels such as
        // "(on a later step)" change, but open editors must stay untouched.
        this.renderMarkers();
        this.updateAnchorLabels();
      }
    });
    store.addEventListener('change', () => this.render());
    // Steps slide in with a short transition; markers measured at the start of
    // it would sit a few pixels off, so measure again once it has finished.
    stage.viewport.addEventListener('transitionend', (e) => {
      if (this.visible && e.target.classList?.contains('step') && e.propertyName === 'transform') this.renderMarkers();
    });

    this.onPickMove = this.onPickMove.bind(this);
    this.onPickClick = this.onPickClick.bind(this);
    this.onPickKey = this.onPickKey.bind(this);
  }

  setVisible(visible) {
    this.visible = visible;
    this.stage.viewport.classList.toggle('show-comments', visible);
    if (this.panel) this.panel.hidden = !visible;
    if (!visible) this.stopPick();
    this.render();
    // The panel takes space, so the stage may need to re-fit.
    requestAnimationFrame(() => this.stage.fit());
  }

  toggle() {
    this.setVisible(!this.visible);
  }

  get slide() {
    return this.deck.slides[this.stage.index] || null;
  }

  commentsForCurrent() {
    const slide = this.slide;
    if (!slide) return [];
    return [...slide.agentComments, ...this.store.forSlide(slide.src)].map((c, i) => ({ ...c, number: i + 1 }));
  }

  render() {
    this.renderMarkers();
    this.renderPanel();
  }

  // Where a comment's marker goes, in slide coordinates.
  // Returns null for whole-slide comments, and { orphan: true, x: null } when
  // the anchor element is gone and there is no fallback position.
  positionFor(comment) {
    const section = this.stage.activeSection;
    if (!section || !comment.anchor) return null;
    const { width, height } = this.deck.size;
    const target = resolveAnchor(section, comment.anchor);
    // Inside a step that isn't revealed yet: no marker until it appears.
    if (target?.closest('.step:not(.step-visible)') && !section.classList.contains('show-all-steps')) {
      return { x: null, y: null, rect: null, orphan: false, pending: true };
    }
    if (target && target.getClientRects().length) {
      const r = this.stage.rectOf(target);
      return { x: r.x + r.width, y: r.y, rect: r, orphan: false };
    }
    if (comment.anchor.x != null && comment.anchor.y != null) {
      const x = comment.anchor.x * width;
      const y = comment.anchor.y * height;
      return { x, y, rect: null, orphan: Boolean(comment.anchor.selector) };
    }
    if (comment.anchor.selector) return { x: null, y: null, rect: null, orphan: true };
    return null;
  }

  renderMarkers() {
    this.markers.replaceChildren();
    this.hideHighlight();
    if (!this.visible || !this.stage.activeSection) return;
    const { width, height } = this.deck.size;
    for (const comment of this.commentsForCurrent()) {
      const pos = this.positionFor(comment);
      if (!pos || pos.x == null) continue;
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = `comment-marker source-${comment.source}`;
      marker.dataset.commentId = comment.id;
      marker.classList.toggle('selected', comment.id === this.selectedId);
      marker.textContent = String(comment.number);
      marker.title = comment.source === 'agent' ? 'Agent comment' : 'Your comment';
      marker.style.left = `${Math.min(Math.max(pos.x, 24), width - 24)}px`;
      marker.style.top = `${Math.min(Math.max(pos.y, 24), height - 24)}px`;
      marker.addEventListener('mouseenter', () => this.showHighlight(this.positionFor(comment)?.rect));
      marker.addEventListener('mouseleave', () => this.hideHighlight());
      marker.addEventListener('click', (e) => {
        e.stopPropagation();
        this.select(comment.id);
      });
      this.markers.append(marker);
    }
  }

  // Updates the highlight in place. Rebuilding the panel here would replace
  // the element under the pointer between the two clicks of a double-click.
  // Refreshes each panel item's anchor label and orphan flag in place.
  updateAnchorLabels() {
    if (!this.panel || !this.visible) return;
    const byId = new Map(this.commentsForCurrent().map((c) => [c.id, c]));
    for (const item of this.panel.querySelectorAll('.comment-item[data-comment-id]')) {
      const comment = byId.get(item.dataset.commentId);
      const label = item.querySelector('.comment-anchor');
      if (!comment || !label) continue;
      const pos = this.positionFor(comment);
      label.textContent = anchorLabel(comment, pos);
      item.classList.toggle('orphan', Boolean(pos?.orphan));
    }
  }

  select(id) {
    this.selectedId = this.selectedId === id ? null : id;
    const nodes = [...this.markers.children, ...(this.panel?.querySelectorAll('.comment-item[data-comment-id]') || [])];
    for (const node of nodes) node.classList.toggle('selected', node.dataset.commentId === this.selectedId);
    const item = this.panel?.querySelector(`.comment-item[data-comment-id="${CSS.escape(id)}"]`);
    item?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  showHighlight(rect) {
    if (!rect) return this.hideHighlight();
    Object.assign(this.highlight.style, {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    this.highlight.hidden = false;
  }

  hideHighlight() {
    this.highlight.hidden = true;
  }

  renderPanel() {
    const panel = this.panel;
    if (!panel || !this.visible) return;
    // Preserve text being typed if the panel re-renders (e.g. another window
    // saved) — but only into the same editor it was typed in.
    const typing = panel.querySelector('.comment-input');
    const typed = typing ? { owner: typing.dataset.owner, value: inputValue(typing) } : null;
    panel.replaceChildren();
    const slide = this.slide;

    const header = el('div', 'comments-header');
    header.append(el('h2', null, slide ? `Comments · slide ${slide.index + 1}` : 'Comments'));
    panel.append(header);

    if (!this.store.available) {
      panel.append(el('p', 'comments-warning', this.store.error || 'Comment server unavailable.'));
    }

    if (this.editable && this.store.available && slide) {
      const actions = el('div', 'comments-actions');
      const pick = button(this.picking ? 'Click an element… (Esc)' : '+ Comment on element', () =>
        this.picking ? this.stopPick() : this.startPick(),
      );
      pick.classList.toggle('active', this.picking);
      const whole = button('+ Comment on slide', () => this.openDraft(null));
      actions.append(pick, whole);
      panel.append(actions);
    }

    const list = el('ol', 'comments-list');
    const comments = this.commentsForCurrent();
    for (const comment of comments) list.append(this.renderItem(comment));
    if (this.draft) list.append(this.renderEditor({ anchor: this.draft.anchor }));
    if (!comments.length && !this.draft) list.append(el('li', 'comments-empty', 'No comments on this slide.'));
    panel.append(list);
    const input = panel.querySelector('.comment-input');
    if (input && typed && input.dataset.owner === typed.owner) setInputValue(input, typed.value);
  }

  renderItem(comment) {
    const item = el('li', `comment-item source-${comment.source}`);
    item.dataset.commentId = comment.id;
    item.classList.toggle('selected', comment.id === this.selectedId);

    const pos = this.positionFor(comment);
    if (pos?.orphan) item.classList.add('orphan');

    if (this.editingId === comment.id) return this.renderEditor(comment, item);

    const meta = el('div', 'comment-meta');
    meta.append(el('span', 'comment-num', String(comment.number)));
    meta.append(el('span', 'comment-source', comment.source === 'agent' ? 'Agent' : 'Presenter'));
    meta.append(el('span', 'comment-anchor', anchorLabel(comment, pos)));
    item.append(meta);

    const body = el('div', 'comment-text');
    // Agent HTML is from the deck's own slide files; edits made in the browser
    // are limited to a few safe tags by serve.js (isSafeCommentHtml).
    if (comment.source === 'agent') body.innerHTML = comment.html;
    else body.textContent = comment.text;
    item.append(body);

    const isAgent = comment.source === 'agent';
    if (this.editable && this.store.available && (!isAgent || comment.raw != null)) {
      const edit = () => {
        this.editingId = comment.id;
        this.draft = null;
        this.renderPanel();
      };
      body.title = 'Double-click to edit';
      body.addEventListener('dblclick', (e) => {
        if (!e.target.closest('a')) edit();
      });
      const actions = el('div', 'comment-item-actions');
      actions.append(
        button('Edit', edit),
        button('Delete', async () => {
          const question = isAgent ? `Delete this agent comment from ${comment.slide}?` : 'Delete this comment?';
          if (!confirm(question)) return;
          await this.guard(() => (isAgent ? this.removeAgent(comment) : this.store.remove(comment.id)));
        }),
      );
      item.append(actions);
    }

    // Recompute on hover: steps or late-loading images may have moved the element.
    item.addEventListener('mouseenter', () => this.showHighlight(this.positionFor(comment)?.rect));
    item.addEventListener('mouseleave', () => this.hideHighlight());
    item.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      // Clicking a comment selects it; the second click of a double-click
      // (e.detail === 2) must not toggle it off again.
      if (e.detail < 2) this.select(comment.id);
    });
    return item;
  }

  renderEditor(comment, item = el('li', 'comment-item editing')) {
    item.classList.add('editing');
    const isNew = !comment.id;
    if (comment.anchor) item.append(el('div', 'comment-meta', anchorLabel(comment, this.positionFor(comment))));

    // Agent comments are HTML (bold, italics, code, links, lists), so they get
    // a rich-text editor; presenter comments are plain text.
    const isAgent = comment.source === 'agent';
    let textarea;
    if (isAgent) {
      textarea = el('div', 'comment-input rich');
      textarea.contentEditable = 'true';
      textarea.setAttribute('role', 'textbox');
      textarea.setAttribute('aria-multiline', 'true');
      textarea.dataset.placeholder = 'Ctrl+B bold · Ctrl+I italic · Ctrl+Enter save';
      textarea.innerHTML = comment.html; // trusted, see renderItem
    } else {
      textarea = document.createElement('textarea');
      textarea.className = 'comment-input';
      textarea.rows = 4;
      textarea.placeholder = 'Context for the presenter… (Ctrl+Enter to save)';
      textarea.value = comment.text || '';
    }
    textarea.dataset.owner = isNew ? 'draft' : comment.id;

    const owner = textarea.dataset.owner;
    const draft = this.draft;
    const save = async () => {
      const text = isAgent ? cleanCommentHtml(textarea) : textarea.value.trim();
      if (!text || this.saving.has(owner)) return;
      this.saving.add(owner);
      saveBtn.disabled = true;
      const ok = await this.guard(async () => {
        if (isNew) await this.store.add({ slide: this.slide.src, anchor: comment.anchor, text });
        else if (isAgent) {
          await this.store.updateAgent(comment, text);
          await refreshAgentComments(this.deck, [comment.slide]);
        } else await this.store.update(comment.id, { text });
      });
      this.saving.delete(owner);
      // Close this editor only if it is still the open one: the presenter may
      // have started another comment while the request was running.
      if (ok && (isNew ? this.draft === draft : this.editingId === comment.id)) {
        this.draft = null;
        this.editingId = null;
      }
      this.render();
    };
    const cancel = () => {
      this.draft = null;
      this.editingId = null;
      this.render();
    };
    textarea.addEventListener('keydown', (e) => {
      e.stopPropagation(); // never trigger slide shortcuts while typing
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
      if (e.key === 'Escape') cancel();
    });

    const actions = el('div', 'comment-item-actions');
    const saveBtn = button(isNew ? 'Add' : 'Save', save);
    saveBtn.classList.add('primary');
    saveBtn.disabled = this.saving.has(owner);
    actions.append(saveBtn, button('Cancel', cancel));
    item.append(textarea, actions);
    if (isAgent) item.append(el('div', 'comment-hint', `Saved into ${comment.slide}`));
    requestAnimationFrame(() => {
      textarea.focus();
      if (isAgent) {
        // Put the caret at the end of the existing text.
        getSelection()?.selectAllChildren(textarea);
        getSelection()?.collapseToEnd();
      }
    });
    return item;
  }

  async removeAgent(comment) {
    await this.store.removeAgent(comment);
    await refreshAgentComments(this.deck, [comment.slide]);
    if (this.selectedId === comment.id) this.selectedId = null;
    this.render();
  }

  openDraft(anchor) {
    this.stopPick();
    this.editingId = null;
    this.draft = { anchor };
    this.render();
    if (anchor) {
      const pos = this.positionFor({ anchor });
      this.showHighlight(pos?.rect);
    }
  }

  async guard(fn) {
    try {
      await fn();
      return true;
    } catch (err) {
      alert(`Could not save comment: ${err.message}`);
      return false;
    }
  }

  // ---- element picking -----------------------------------------------------

  startPick() {
    if (this.picking || !this.stage.activeSection) return;
    this.picking = true;
    this.draft = null;
    this.stage.viewport.classList.add('picking');
    this.stage.viewport.addEventListener('pointermove', this.onPickMove, true);
    this.stage.viewport.addEventListener('click', this.onPickClick, true);
    window.addEventListener('keydown', this.onPickKey, true);
    this.renderPanel();
  }

  stopPick() {
    if (!this.picking) return;
    this.picking = false;
    this.stage.viewport.classList.remove('picking');
    this.stage.viewport.removeEventListener('pointermove', this.onPickMove, true);
    this.stage.viewport.removeEventListener('click', this.onPickClick, true);
    window.removeEventListener('keydown', this.onPickKey, true);
    this.hideHighlight();
    this.renderPanel();
  }

  pickTarget(node) {
    const section = this.stage.activeSection;
    if (!section || !(node instanceof Element) || !section.contains(node)) return null;
    if (node.closest('.slide-chrome')) return section;
    // Inside an SVG, anchor to the outermost <svg> rather than individual shapes.
    let el = node;
    while (el.ownerSVGElement && section.contains(el.ownerSVGElement)) el = el.ownerSVGElement;
    while (el !== section && INLINE_TAGS.has(el.localName)) el = el.parentElement;
    return el;
  }

  onPickMove(e) {
    const target = this.pickTarget(e.target);
    if (!target || target === this.stage.activeSection) return this.hideHighlight();
    this.showHighlight(this.stage.rectOf(target));
  }

  onPickClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const section = this.stage.activeSection;
    const target = this.pickTarget(e.target);
    if (!section || !target) return this.stopPick();

    const { width, height } = this.deck.size;
    const point = this.stage.pointToSlide(e.clientX, e.clientY);
    const anchor = {
      x: clamp01(point.x / width),
      y: clamp01(point.y / height),
    };
    if (target !== section) {
      // Anchor fallback position = the element's top-right corner, where the marker sits.
      const r = this.stage.rectOf(target);
      anchor.selector = selectorFor(target, section);
      anchor.x = clamp01((r.x + r.width) / width);
      anchor.y = clamp01(r.y / height);
      anchor.label = describeElement(target);
    }
    this.openDraft(anchor);
  }

  onPickKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.stopPick();
    }
  }
}

// Turns the rich-text editor's content into the small HTML subset that serve.js
// accepts: p, br, em, strong, code, a[href], ul, ol, li. Other tags are
// unwrapped (their text is kept); all attributes except a safe href are dropped.
//
// Usage: cleanCommentHtml(editorDiv) → 'Ask about <strong>Q3</strong>'  ('' if empty)
const CLEAN_TAGS = { P: 'p', DIV: 'p', BR: 'br', EM: 'em', I: 'em', STRONG: 'strong', B: 'strong', CODE: 'code', A: 'a', UL: 'ul', OL: 'ol', LI: 'li' };

export function cleanCommentHtml(root) {
  const out = document.createElement('div');
  const copy = (from, to) => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) to.append(node.data);
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = CLEAN_TAGS[node.tagName];
        if (!tag) {
          copy(node, to);
          continue;
        }
        const clean = document.createElement(tag);
        if (tag === 'a') {
          const href = node.getAttribute('href');
          if (!isSafeHref(href)) {
            copy(node, to);
            continue;
          }
          clean.setAttribute('href', href);
        }
        // A paragraph inside a paragraph or list item (pasted <div><div>) would
        // be invalid HTML: keep its text, separated by a line break.
        if (tag === 'p' && to.closest?.('p, li')) {
          if (to.lastChild) to.append(document.createElement('br'));
          copy(node, to);
          continue;
        }
        // Attach first so closest() above sees the real ancestors.
        to.append(clean);
        if (tag !== 'br') copy(node, clean);
      }
    }
  };
  copy(root, out);
  // Editors leave trailing <br> and empty paragraphs behind.
  while (out.lastChild && (out.lastChild.nodeName === 'BR' || (out.lastChild.nodeName === 'P' && !out.lastChild.textContent.trim()))) out.lastChild.remove();
  return out.textContent.trim() ? out.innerHTML.trim() : '';
}

function inputValue(input) {
  return input.isContentEditable ? input.innerHTML : input.value;
}

function setInputValue(input, value) {
  if (input.isContentEditable) input.innerHTML = value; // the same editor's own content
  else input.value = value;
}

function anchorLabel(comment, pos) {
  if (!comment.anchor) return 'Whole slide';
  if (pos?.pending) return `${comment.anchor.label || comment.anchor.selector} (on a later step)`;
  if (pos?.orphan) return `${comment.anchor.label || comment.anchor.selector} (element not found)`;
  if (comment.anchor.label) return comment.anchor.label;
  if (comment.anchor.selector) return comment.anchor.selector;
  return 'Point on slide';
}

function clamp01(n) {
  return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, onClick) {
  const b = el('button', 'btn', label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
