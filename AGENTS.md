# Agent guide: writing slides

This repo is a presentation skeleton. A person sets the topic, title and brand.
**Agents write the slides.** A presenter rehearses and presents with them.

Read this file fully before creating or editing slides.

## What you may edit

| Path                 | Who edits it          | Purpose                                 |
|----------------------|-----------------------|-----------------------------------------|
| `slides/*.html`      | agents                | one slide per file                      |
| `deck.json`          | agents (slide order)  | title, size, theme, branding, order     |
| `theme/`             | when asked            | brand CSS, logo, fonts, images          |
| `assets/`            | agents                | images, SVGs, data for slides           |
| `comments.json`      | **read only**         | presenter's own comments (see below)    |
| `engine/`, `*.html`  | **do not edit**       | the framework                           |

## How the pieces fit

```
deck.json ──► order, theme, branding
   │
   ├─► slides/01-title.html ┐
   ├─► slides/02-….html     ├─► rendered in index.html
   └─► slides/03-….html     ┘   + presenter.html
                 │
                 ├─ <aside class="notes">   speaker notes
                 └─ <aside class="comment"> presenter context
comments.json ◄── comments the presenter adds in the browser
```

## Workflow

1. Create a slide: `node tools/new-slide.js "Title" [--layout <name>] [--after slides/NN-x.html]`.
   This copies `templates/slide.html` and registers the file in `deck.json`. It is
   safe to run from several agents at the same time.
   Or copy the template yourself and add the path to `deck.json` `"slides"`.
2. Write the content (contract below).
3. Validate: `node tools/check.js`. Fix every error.
4. If a browser is available, run `node serve.js` and look at
   `http://127.0.0.1:8080/#/N`. The page reloads by itself when files change.

Parallel agents: each agent owns its own slide files. Only `deck.json` is shared.
Make edits to it small (insert one line); do not rewrite the whole file.

## The slide contract

```html
<section class="slide layout-title" data-title="Short title">
  <h1 id="intro-headline">Headline</h1>
  <p class="subtitle">Supporting line</p>

  <aside class="notes">What to say on this slide.</aside>
  <aside class="comment" data-for="#intro-headline">
    Context about this element, for the presenter only.
  </aside>
</section>
```

- **Exactly one** `<section class="slide …">` per file. No `<html>`, `<head>` or `<body>`.
- `data-title` is a short title shown in the overview and presenter view.
- Canvas is **1920×1080 px**, scaled to fit the screen. Write sizes for that
  canvas. Text under 24px is unreadable when projected.
- Content must fit: the slide clips overflow and nothing scrolls. If it doesn't
  fit, split the slide.
- All slides share one page. **Prefix ids with the slide name** (`pricing-chart`,
  not `chart`) and scope any slide CSS:
  `<style>[data-slide="slides/05-pricing.html"] .bar { … }</style>`.
- Paths (`src`, `href`, `url()` in inline styles) are relative to the **deck root**,
  e.g. `assets/chart.svg`, not `../assets/chart.svg`.
- Use theme tokens (`var(--color-primary)`), not hard-coded brand colors, so the
  slide follows the brand theme.
- Prefer static HTML, CSS and inline SVG for charts and diagrams. `<script>` tags
  run once, in the audience and presenter windows. To react to the slide being
  shown, listen on the section: `slideenter`, `slideleave`, `slidestep`.
  Never load external libraries: the project has zero dependencies.
- In scripts, find elements **inside your own slide**, not in the whole page:
  `document.currentScript.closest('section.slide').querySelector('#pricing-chart')`.
  (Use a plain `<script>`; `document.currentScript` is `null` in `type="module"`.)
  The overview and the next-slide preview hold copies of every slide with the same ids.
- **Nothing may load from another host.** The deck sends a Content-Security-Policy
  that only allows its own files, so `https://…` images, fonts, stylesheets, scripts
  and `fetch()` calls are blocked by the browser. Download what you need into
  `assets/` or `theme/`. Links (`<a href="https://…">`) are fine.

## Layouts

Put a layout class on the section. Without one, you get a regular slide: an `<h2>`
headline followed by `<div class="body">…</div>`.

| Class              | Use for                         | Structure                                        |
|--------------------|---------------------------------|--------------------------------------------------|
| *(none)*           | regular content                 | `h2` + `div.body`                                |
| `layout-title`     | opening slide                   | `p.eyebrow`, `h1`, `p.subtitle`, `p.meta`        |
| `layout-section`   | chapter divider                 | `p.eyebrow`, `h1`, optional `p.large`            |
| `layout-statement` | one big message, centered       | `h1` or `h2`, optional `p`                       |
| `layout-quote`     | quotation                       | `blockquote`, `p.attribution`                    |
| `layout-split`     | text + image, half and half     | `div.split-text` + `div.split-media > img/svg`   |
| `layout-image`     | full-bleed image                | `img` + optional `div.caption`                   |
| `layout-code`      | code                            | `h2` + `pre > code` (escape `<` as `&lt;`)       |
| `layout-blank`     | fully custom                    | anything (no padding)                            |

Modifiers on the section: `theme-dark` (dark slide), `bg-primary` (brand-color background),
`data-chrome="none"` (hides logo, footer and number).

## Utilities

`cols` (2 columns), `cols cols-3`, `cols cols-4` · `stack` (vertical with gap) ·
`row` · `grow` · `center` · `card` · `eyebrow` · `kpi` + `kpi-label` (big number) ·
`badge` · `muted` · `primary` / `secondary` / `accent` (text color) · `small` ·
`large` · `text-center` · `fit` (image contain).

Tokens you can use in inline styles: `--color-{bg,fg,muted,primary,on-primary,secondary,accent,surface,border}`,
`--font-{heading,body,mono}`, `--fs-{display,h1,h2,h3,body,small,code}`, `--gap`, `--radius`.

## Steps (incremental reveal)

Add `class="step"` to elements that should appear one click at a time, in document
order. `data-step="N"` puts an element on click N, and elements with the same N
appear together. Steps without a number are numbered 1, 2, 3… in document order, so
for full control either number every step on a slide or none of them.

## Notes and comments: context for the presenter

Comments exist so the presenter has **more context than the slide shows**. Write
them as a well-prepared colleague would:

- **Speaker notes** (`<aside class="notes">`): what to say, in order. Short
  paragraphs or bullets. Shown in the presenter view.
- **Comments** (`<aside class="comment">`): background the presenter should know,
  but which isn't on the slide:
  - sources and caveats behind numbers ("Q3 data, excludes EMEA")
  - likely audience questions with suggested answers
  - definitions, history, and why a decision was made
  - timing hints ("skip if behind schedule")
- Pin a comment to an element with `data-for="<css selector>"`, usually
  `data-for="#some-id"`. Give that element an `id` (or a `data-anchor`). Without
  `data-for`, the comment applies to the whole slide.
- Comment HTML may use `<em>`, `<strong>`, `<code>`, `<a>`, `<ul>`.
- The presenter can **edit or delete your comments in the browser**. The server then
  rewrites that `<aside class="comment">` in the slide file (its inner HTML only;
  `data-for` stays). Treat their wording as final: don't revert it or re-add a comment
  they deleted.
- Notes and comments never appear on the audience screen or in the PDF.

## Presenter comments (`comments.json`)

The presenter adds their own comments in the browser. They are stored in
`comments.json`:

```json
{ "version": 1, "comments": [
  { "id": "…", "slide": "slides/04-results.html",
    "anchor": { "selector": "#kpi-speed", "x": 0.21, "y": 0.22,
                "label": "div “4× faster…”" },
    "text": "Mention the pilot customers by name.",
    "created": "…", "updated": "…" } ] }
```

Read them when revising a slide: they tell you what the presenter cares about.
Don't edit or delete them unless asked. If you rename a slide file, tell the person:
its presenter comments still point to the old path. Comments anchor to `#id`
selectors where possible, so **keep existing ids stable** when you edit a slide.

## Checklist before you finish

- [ ] `node tools/check.js` passes with no errors.
- [ ] Each slide has one clear message, a `data-title`, and content that fits.
- [ ] Ids are prefixed with the slide name; `data-for` targets exist.
- [ ] Notes and comments give the presenter real context, not a copy of the slide text.
- [ ] Brand colors come from tokens; assets are local (no `https://` loads).
