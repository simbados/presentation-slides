// Agent comments in slide *source text*, shared by the browser and serve.js.
//
// The presenter can edit or delete an agent comment (<aside class="comment">)
// in the browser; serve.js then rewrites exactly that element in the slide
// file. Both sides use the functions below so they agree on which <aside> is
// "comment number i" and on what HTML may be written back.
//
// Usage:
//   findCommentAsides('<aside class="comment" data-for="#a">Hi <em>you</em></aside>')
//     → [{ start: 0, end: 59, innerStart: 36, innerEnd: 51, inner: 'Hi <em>you</em>' }]
//   isSafeCommentHtml('Read <a href="https://x.test">this</a>')  → true
//   isSafeCommentHtml('<img src=x onerror=alert(1)>')             → false

// Tags a comment may contain after editing in the browser. <br> is the only void tag.
export const COMMENT_TAGS = new Set(['p', 'br', 'em', 'strong', 'code', 'a', 'ul', 'ol', 'li']);

// Finds every <aside class="… comment …"> outside HTML comments, <script> and
// <style>, in document order.
export function findCommentAsides(source) {
  // Blank out regions whose contents are not markup, keeping offsets intact.
  const masked = source.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, (m) => ' '.repeat(m.length));
  const found = [];
  // Attribute values are matched as quoted strings, so a '>' inside one
  // (data-for=".body > ul") doesn't end the tag early.
  const re = /<aside\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/aside\s*>/gi;
  for (const m of masked.matchAll(re)) {
    const cls = m[1].match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
    if (!cls.split(/\s+/).includes('comment')) continue;
    const innerStart = m.index + '<aside'.length + m[1].length + 1;
    const innerEnd = innerStart + m[2].length;
    found.push({ start: m.index, end: m.index + m[0].length, innerStart, innerEnd, inner: source.slice(innerStart, innerEnd) });
  }
  return found;
}

// Links may point to http(s), mailto, or a relative path/anchor. Blocks
// javascript:, data: and anything that could break out of the attribute.
export function isSafeHref(href) {
  if (typeof href !== 'string' || !href || href.length > 2000) return false;
  if (/[\s<>"'`\\\x00-\x1f]/.test(href)) return false;
  return /^(https?:\/\/|mailto:)/i.test(href) || !/^[^/?#]*:/.test(href);
}

// Strict check (not a sanitizer) for HTML written into a slide file: only
// COMMENT_TAGS, no attributes except a safe href on <a>, balanced tags.
export function isSafeCommentHtml(html) {
  if (typeof html !== 'string') return false;
  const token = /<(\/?)([a-z]+)(?:\s+href="([^"]*)")?\s*(\/?)>|[^<]+/y;
  const open = [];
  let i = 0;
  while (i < html.length) {
    token.lastIndex = i;
    const m = token.exec(html);
    if (!m) return false;
    i = token.lastIndex;
    const [, closing, tag, href, selfClose] = m;
    if (tag === undefined) continue; // text
    if (!COMMENT_TAGS.has(tag)) return false;
    if (href !== undefined) {
      // Only &amp; may appear, so entities can't hide a "javascript:" scheme.
      if (tag !== 'a' || closing || /&(?!amp;)/.test(href) || !isSafeHref(href.replace(/&amp;/g, '&'))) return false;
    }
    if (tag === 'br') {
      if (closing) return false;
    } else if (selfClose) {
      return false;
    } else if (closing) {
      if (open.pop() !== tag) return false;
    } else {
      open.push(tag);
    }
  }
  return open.length === 0;
}
