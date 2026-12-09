// Live reload via serve.js Server-Sent Events.
//   'reload'   → a slide, theme or engine file changed → reload the page (hash keeps the slide)
//   'comments' → comments.json changed → re-fetch comments only
//
// Usage:
//   connectLive({ onComments: () => store.load() });

export function connectLive({ onComments } = {}) {
  if (!('EventSource' in window)) return;
  const source = new EventSource('api/events');
  let opened = false;
  source.addEventListener('open', () => (opened = true));
  source.addEventListener('reload', () => location.reload());
  source.addEventListener('comments', () => onComments?.());
  // A plain static server has no /api/events; stop retrying in that case.
  source.addEventListener('error', () => {
    if (!opened) source.close();
  });
}
