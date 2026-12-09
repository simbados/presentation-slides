// Small shared UI helpers.

// True when a key event comes from a text field (don't hijack typing).
export function isTyping(e) {
  const t = e.target;
  return Boolean(t?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));
}

export function showFatal(err) {
  console.error(err);
  const box = document.createElement('div');
  box.className = 'fatal';
  const h = document.createElement('h1');
  h.textContent = 'The deck could not be loaded';
  const p = document.createElement('p');
  p.textContent = err.message;
  const hint = document.createElement('p');
  hint.className = 'fatal-hint';
  hint.textContent = 'Run "node serve.js" in the project folder and open the URL it prints.';
  box.append(h, p, hint);
  document.body.replaceChildren(box);
}

let toastTimer;
export function toast(message, ms = 3500) {
  let node = document.querySelector('.toast');
  if (!node) {
    node = document.createElement('div');
    node.className = 'toast';
    node.setAttribute('role', 'status');
    document.body.append(node);
  }
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), ms);
}
