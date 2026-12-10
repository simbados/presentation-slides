# Presentation skeleton

A zero-dependency presentation framework (plain HTML, CSS and JavaScript). You set
up the skeleton, **agents write the slides**, and you present with a presenter view
and **comments that give you context**, pinned to slide elements like comments in
an online slide editor.

```
┌──────────────┐  slides/*.html  ┌──────────────┐
│ You: deck,   │ ──────────────► │ Agents write │
│ brand, brief │                 │ slides+notes │
└──────────────┘ ◄────────────── └──────────────┘
        │     comments.json (your context)
        ▼
┌──────────────────────────────────────┐
│ Audience view   ◄─sync─►  Presenter  │
└──────────────────────────────────────┘
```

## Quick start

```sh
node serve.js            # Node 20+, no npm install needed
```

Open <http://127.0.0.1:8080/>. Press `P` for the presenter view.
Opening `index.html` directly from disk doesn't work: slides are loaded with
`fetch`, so use the server.

`PORT=3000 node serve.js` changes the port. `HOST=0.0.0.0 node serve.js` makes the
deck reachable from other machines.

The server only answers requests addressed to `localhost`/`127.0.0.1` unless you set
`HOST` (this stops other websites from reaching it through DNS tricks). It doesn't
serve repo files such as `serve.js`, `tools/`, `templates/`, `docs/` or `*.md`.

### No external hosts

The deck only loads its own files. The server sends a Content-Security-Policy (also
set in `index.html` and `presenter.html`) that blocks scripts, styles, fonts, images
and requests from any other host, while inline `<script>` in slides keeps working.
`node tools/check.js` reports remote URLs in slides, theme CSS and `deck.json` as
errors.

## Starting a new presentation

1. Edit `deck.json`: set the `title`, `branding.footer` and `branding.logo`.
2. Edit `theme/brand.css`: colors, fonts and logo placement (see below).
3. Delete the sample slides in `slides/` and empty the `"slides"` array.
4. Ask an agent to create the slides. Agents follow [`AGENTS.md`](AGENTS.md).
   For example: *"Read AGENTS.md, then write a 10-slide deck on <topic> for
   <audience>. Include speaker notes and presenter comments with sources and likely
   questions."*
5. Rehearse: press `C` to see the comments and add your own.

## Keyboard

| Audience view    |                          | Presenter view |                      |
|------------------|--------------------------|----------------|----------------------|
| → ↓ Space PgDn   | next step or slide       | → ← etc.       | navigate (synced)    |
| ← ↑ PgUp         | previous                 | `T`            | start / pause timer  |
| Home / End       | first / last slide       | `R`            | reset timer          |
| `O`              | overview grid            |                |                      |
| `P`              | open presenter view      |                |                      |
| `C`              | show / hide comments     |                |                      |
| `F`              | fullscreen               |                |                      |
| `B` or `.`       | black screen             |                |                      |
| `?`              | help                     |                |                      |

Clickers that send PageUp and PageDown work out of the box.

In the presenter view, drag the lines between the three columns to resize them
(your browser remembers the sizes). Double-click a line to reset it.
The *Steps* box at the bottom of the middle column shows how many reveals the
current slide has, how many are shown, and where the next click goes.

## Comments

- **Agent comments** live in the slide file as `<aside class="comment" data-for="#id">`.
  Double-click one (or press **Edit**) to change it, with bold, italics and links kept;
  saving rewrites that `<aside>` in the slide file. **Delete** removes it from the file.
  Other open windows update without reloading.
- **Your comments**: press `C`, then **+ Comment on element** and click anything
  on the slide, or **+ Comment on slide**. They are saved to `comments.json`
  (the skeleton's `.gitignore` excludes it; remove that line in a real
  presentation to commit your comments). Double-click one to edit it.
- Comments only appear in the presenter view, or in the audience view after
  pressing `C`. They never appear in the PDF.
- If an element you commented on is removed, the marker falls back to its last
  known position and the comment is flagged *element not found*.

## Branding

All visual decisions are CSS tokens in `engine/slide.css`. Override them in
`theme/brand.css`, or add more theme files to `deck.json` `"theme"`.

```css
:root {
  --color-primary: #e4002b;
  --font-heading: 'Brand Sans', system-ui, sans-serif;
  --section-bg: #111;
  --logo-h: 56px;
}
```

Put brand fonts in `theme/fonts/` with `@font-face` so the deck works offline.
Brand-specific CSS beyond tokens, such as accent bars or backgrounds, can go in
the same file.

## Print / PDF

Print from the browser (`Ctrl/Cmd+P`, then *Save as PDF*). You get one page per
slide, at the slide's size, with every step revealed. Turn on *Background
graphics* if your browser asks.

## Layout of the repo

```
index.html, presenter.html   app shells
serve.js                     static server + comments API + live reload
deck.json                    title, size, theme, branding, slide order
slides/                      one HTML fragment per slide
theme/                       brand.css, logo, fonts
templates/slide.html         starting point for new slides
tools/check.js               validates the deck (no browser needed)
tools/new-slide.js           scaffolds a slide and registers it
engine/                      the framework (JS + CSS)
comments.json                your comments (created on first save)
```
