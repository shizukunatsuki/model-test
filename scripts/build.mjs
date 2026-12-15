#!/usr/bin/env node
/**
 * Build the shareable site from public/.
 *
 * Every file under public/ is copied to dist/ as-is, and every HTML file found
 * there becomes a card in the generated gallery. Nothing is hardcoded: add a
 * file under public/, build again, and it shows up.
 */
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(HERE, '..');
export const DEFAULT_PUBLIC_DIR = path.join(REPO_ROOT, 'public');
export const DEFAULT_DIST_DIR = path.join(REPO_ROOT, 'dist');

const RESERVED_ROOT_FILES = new Set(['index.html', 'index.htm', '404.html', '404.htm']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const SEARCH_THRESHOLD = 2;

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

export function decodeEntities(input) {
  return String(input).replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g,
    (match, body) => {
      if (body.startsWith('#')) {
        const isHex = body[1] === 'x' || body[1] === 'X';
        const codePoint = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        const isInvalid =
          !Number.isInteger(codePoint) ||
          codePoint < 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff);
        return isInvalid ? match : String.fromCodePoint(codePoint);
      }
      return NAMED_ENTITIES[body.toLowerCase()] ?? match;
    },
  );
}

function truncate(text, maxLength) {
  const characters = Array.from(text);
  if (characters.length <= maxLength) return text;
  return `${characters.slice(0, maxLength - 1).join('').trimEnd()}…`;
}

function cleanText(raw, maxLength) {
  const text = decodeEntities(raw.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  return truncate(text, maxLength);
}

function prettifyFileName(fileName) {
  const base = path.basename(fileName, path.extname(fileName));
  return base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim() || fileName;
}

function getAttribute(tag, name) {
  const pattern = new RegExp(
    "\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'=<>`]+))",
    'i',
  );
  const match = tag.match(pattern);
  return match ? match[1] ?? match[2] ?? match[3] ?? '' : null;
}

/**
 * Read a human-friendly title and optional description from an HTML artifact.
 * Falls back to a prettified file name when <title> is missing or empty.
 */
export function extractMetadata(html, fileName = 'untitled.html') {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch && cleanText(titleMatch[1], 120)) || prettifyFileName(fileName);

  let description = '';
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = getAttribute(tag, 'name');
    if (!name || name.trim().toLowerCase() !== 'description') continue;
    const content = getAttribute(tag, 'content');
    if (!content) continue;
    const text = cleanText(content, 200);
    if (text) {
      description = text;
      break;
    }
  }

  return { title, description };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const decimals = value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals).replace(/\.0$/, '')} ${units[unit]}`;
}

function encodePath(relativePath) {
  return relativePath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

/**
 * Map a file in public/ to its canonical public URL under Workers' default
 * "auto-trailing-slash" HTML handling. Artifacts keep their real file names,
 * but their share URLs are pretty: page.html -> page, folder/index.html -> folder/.
 */
export function artifactUrl(relativePath) {
  const extension = path.posix.extname(relativePath).toLowerCase();
  if (!HTML_EXTENSIONS.has(extension)) return encodePath(relativePath);

  const segments = relativePath.slice(0, -extension.length).split('/');
  if (segments[segments.length - 1].toLowerCase() === 'index') {
    segments.pop();
    return segments.length > 0 ? `${encodePath(segments.join('/'))}/` : '';
  }
  return encodePath(segments.join('/'));
}

async function listFiles(directory, root = directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(absolute, root)));
    } else if (entry.isFile()) {
      files.push(path.relative(root, absolute).split(path.sep).join('/'));
    }
  }
  return files;
}

const FAVICON =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
      '<circle cx="32" cy="37" r="24" fill="#ffb39c"/>' +
      '<path d="M33 17c1-8 9-13 17-9-1 9-8 13-17 9Z" fill="#9dd8c4"/>' +
      '</svg>',
  );

const PEACH_MARK = `
<svg class="mark" viewBox="0 0 64 64" aria-hidden="true">
  <defs>
    <radialGradient id="peachGradient" cx="34%" cy="28%" r="82%">
      <stop offset="0" stop-color="#fff4ee"/>
      <stop offset=".42" stop-color="#ffc8b3"/>
      <stop offset="1" stop-color="#ff9b8e"/>
    </radialGradient>
  </defs>
  <path d="M32 18C20 9 6 18 7 33c1 15 11 24 25 24s24-9 25-24C58 18 44 9 32 18Z" fill="url(#peachGradient)"/>
  <path d="M33 18c1-8 9-14 18-10-1 9-9 14-18 10Z" fill="#a9dcc9"/>
  <path d="M32 18c-2-6-7-10-13-10" fill="none" stroke="#7db7a5" stroke-width="2.6" stroke-linecap="round"/>
  <ellipse cx="22" cy="32" rx="4.5" ry="7.5" fill="#fff" opacity=".34" transform="rotate(-22 22 32)"/>
</svg>`;

const ARROW = `
<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M4 12 12 4"/>
  <path d="M5.5 4H12v6.5"/>
</svg>`;

const STYLES = `
:root {
  color-scheme: light;
  --cream: #fffaf6;
  --ink: #493843;
  --ink-soft: #756270;
  --muted: #8b7884;
  --peach: #ffb7a1;
  --peach-deep: #c96860;
  --peach-wash: #ffe7dd;
  --mint: #bde8da;
  --mint-deep: #327c6e;
  --mint-wash: #e6f6f0;
  --line: rgba(196, 157, 160, 0.3);
  --card: rgba(255, 255, 255, 0.8);
  --shadow: 0 24px 50px -32px rgba(151, 96, 104, 0.42);
  --mono: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
}

* { box-sizing: border-box; }

html { scroll-behavior: smooth; }

body {
  margin: 0;
  min-height: 100vh;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB",
    "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: var(--ink);
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  background:
    radial-gradient(1100px 680px at 90% -10%, rgba(255, 214, 196, 0.78), transparent 62%),
    radial-gradient(900px 660px at -12% 24%, rgba(204, 238, 227, 0.72), transparent 58%),
    linear-gradient(180deg, #fffaf6 0%, #fff7f1 52%, #f4fbf7 100%);
  background-attachment: fixed;
}

body::before {
  content: "";
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background-image: radial-gradient(rgba(255, 255, 255, 0.8) 1.2px, transparent 1.2px);
  background-size: 26px 26px;
  opacity: 0.34;
}

.ambient {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
}

.blob {
  position: absolute;
  border-radius: 999px;
  filter: blur(46px);
}

.blob-peach {
  width: 340px;
  height: 340px;
  right: -90px;
  top: -130px;
  opacity: 0.55;
  background: radial-gradient(circle at 35% 35%, #ffd9c7, #ffb7a1 60%, transparent 72%);
}

.blob-mint {
  width: 310px;
  height: 310px;
  left: -120px;
  top: 34%;
  opacity: 0.45;
  background: radial-gradient(circle at 50% 45%, #d5f3e8, #bde8da 55%, transparent 72%);
}

.blob-butter {
  width: 230px;
  height: 230px;
  right: 8%;
  bottom: -110px;
  opacity: 0.55;
  background: radial-gradient(circle, #fff1c9, transparent 70%);
}

.shell {
  position: relative;
  z-index: 1;
  width: min(1080px, calc(100% - 40px));
  margin: 0 auto;
  padding: clamp(42px, 7vw, 84px) 0 44px;
}

.hero-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px 20px;
}

.mark {
  flex: 0 0 auto;
  width: 68px;
  height: 68px;
  filter: drop-shadow(0 10px 16px rgba(255, 153, 141, 0.34));
  animation: bob 5.5s ease-in-out infinite;
}

@keyframes bob {
  50% { transform: translateY(-4px) rotate(-4deg); }
}

.eyebrow {
  margin: 0 0 4px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.76rem;
  font-weight: 700;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--peach-deep);
}

h1 {
  margin: 0;
  font-size: clamp(2.2rem, 5vw, 3.4rem);
  font-weight: 800;
  line-height: 1.16;
  letter-spacing: 0.06em;
}

.lede {
  max-width: 36em;
  margin: 18px 0 0;
  font-size: clamp(1rem, 1.6vw, 1.08rem);
  color: var(--ink-soft);
}

.meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 14px 24px;
  margin-top: 28px;
  padding-bottom: 22px;
  border-bottom: 1px dashed rgba(196, 157, 160, 0.5);
}

.counts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  margin: 0;
  font-size: 0.94rem;
  color: var(--ink-soft);
}

.count strong {
  margin: 0 2px;
  font-size: 1.18rem;
  font-weight: 800;
  color: var(--ink);
}

.sep { color: #c5aab2; }

.search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 0 1 320px;
  min-width: min(100%, 260px);
}

.search svg {
  position: absolute;
  left: 16px;
  width: 17px;
  height: 17px;
  color: var(--muted);
  pointer-events: none;
}

.search input {
  width: 100%;
  appearance: none;
  padding: 11px 18px 11px 42px;
  border: 1.5px solid var(--line);
  border-radius: 999px;
  outline: none;
  background: rgba(255, 255, 255, 0.74);
  color: var(--ink);
  font: inherit;
  font-size: 0.94rem;
  transition: border-color 0.2s ease, box-shadow 0.2s ease, background 0.2s ease;
}

.search input::placeholder { color: #9c8994; }

.search input:focus {
  border-color: var(--peach);
  background: #fff;
  box-shadow: 0 0 0 4px rgba(255, 183, 161, 0.24);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

[hidden] { display: none !important; }

.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
  gap: 20px;
  margin-top: 28px;
}

.card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 208px;
  padding: 22px 24px 20px;
  overflow: hidden;
  border: 1.5px solid rgba(255, 255, 255, 0.92);
  border-radius: 26px;
  background: var(--card);
  box-shadow: var(--shadow), inset 0 0 0 1px rgba(255, 255, 255, 0.58);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  color: inherit;
  text-decoration: none;
  transition: transform 0.25s ease, box-shadow 0.25s ease, border-color 0.25s ease;
}

.card::after {
  content: "";
  position: absolute;
  right: -34px;
  bottom: -52px;
  width: 160px;
  height: 160px;
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(circle at 40% 40%, rgba(255, 224, 211, 0.82), rgba(255, 224, 211, 0) 70%);
  transition: transform 0.35s ease;
}

.card:nth-child(3n + 2)::after {
  background: radial-gradient(circle at 40% 40%, rgba(213, 243, 232, 0.88), rgba(213, 243, 232, 0) 70%);
}

.card:nth-child(3n + 3)::after {
  background: radial-gradient(circle at 40% 40%, rgba(255, 242, 206, 0.92), rgba(255, 242, 206, 0) 70%);
}

.card:hover {
  transform: translateY(-5px);
  border-color: rgba(255, 183, 161, 0.78);
  box-shadow: 0 30px 55px -30px rgba(151, 96, 104, 0.55), 0 0 0 4px rgba(255, 255, 255, 0.34);
}

.card:hover::after { transform: scale(1.22) translate(-6px, -6px); }

.card:focus-visible {
  outline: 3px solid var(--mint-deep);
  outline-offset: 4px;
}

.card-top {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.idx {
  font-family: var(--mono);
  font-size: 0.82rem;
  font-weight: 700;
  letter-spacing: 0.1em;
  color: #c47b70;
}

.pill {
  display: inline-flex;
  align-items: center;
  max-width: 70%;
  padding: 4px 12px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--mint-wash);
  color: var(--mint-deep);
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-title {
  position: relative;
  z-index: 1;
  font-size: 1.46rem;
  font-weight: 800;
  line-height: 1.38;
  letter-spacing: 0.02em;
  overflow-wrap: anywhere;
}

.card-desc {
  position: relative;
  z-index: 1;
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: 0.92rem;
  line-height: 1.7;
  color: var(--ink-soft);
}

.card-foot {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-top: auto;
  padding-top: 14px;
  border-top: 1px dashed rgba(196, 157, 160, 0.42);
  font-size: 0.82rem;
  color: var(--muted);
}

.file {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  font-family: var(--mono);
}

.file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.size { flex: 0 0 auto; color: #94808c; }

.open {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 6px;
  font-weight: 700;
  color: var(--peach-deep);
  transition: gap 0.2s ease;
}

.open svg {
  width: 14px;
  height: 14px;
}

.card:hover .open { gap: 9px; }

.no-results {
  margin: 30px 0 0;
  padding: 38px 20px;
  border: 1.5px dashed var(--line);
  border-radius: 24px;
  background: rgba(255, 255, 255, 0.46);
  color: var(--ink-soft);
  text-align: center;
}

.empty {
  margin-top: 28px;
  padding: 56px 28px;
  border: 2px dashed rgba(196, 157, 160, 0.42);
  border-radius: 28px;
  background: rgba(255, 255, 255, 0.52);
  text-align: center;
}

.empty-face {
  display: inline-block;
  font-size: 2.4rem;
  line-height: 1;
  filter: drop-shadow(0 10px 14px rgba(255, 153, 141, 0.28));
}

.empty h2 {
  margin: 12px 0 6px;
  font-size: 1.3rem;
  letter-spacing: 0.03em;
}

.empty p {
  margin: 0;
  font-size: 0.94rem;
  color: var(--ink-soft);
}

code {
  padding: 2px 7px;
  border: 1px solid rgba(196, 157, 160, 0.25);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.65);
  color: var(--ink-soft);
  font-family: var(--mono);
  font-size: 0.84em;
}

.foot {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 18px;
  margin-top: 44px;
  padding-top: 22px;
  border-top: 1px dashed rgba(196, 157, 160, 0.35);
  font-size: 0.82rem;
  color: var(--muted);
}

.foot .sweet { color: #bd7c73; }

/* 404 */
.lost-shell {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 48px 0;
}

.lost-card {
  width: min(100%, 520px);
  margin: 0 auto;
  text-align: center;
}

.lost-card .mark {
  width: 78px;
  height: 78px;
  margin: 0 auto 4px;
}

.code {
  margin: 0;
  font-family: var(--mono);
  font-size: clamp(4.4rem, 15vw, 7rem);
  font-weight: 800;
  line-height: 1.05;
  letter-spacing: 0.08em;
  background: linear-gradient(135deg, #e8827a, #f4b08d 48%, #6fbfae);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.lost-card h1 {
  margin-top: 6px;
  font-size: clamp(1.7rem, 4.4vw, 2.3rem);
  letter-spacing: 0.04em;
}

.lost-card .lede { margin: 12px auto 0; }

.home-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 28px;
  padding: 12px 26px;
  border-radius: 999px;
  background: linear-gradient(135deg, #ffb7a1, #ffd3b9);
  box-shadow: 0 16px 30px -16px rgba(215, 118, 111, 0.75);
  color: #583a40;
  font-weight: 700;
  font-size: 0.95rem;
  text-decoration: none;
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}

.home-link:hover {
  transform: translateY(-2px);
  box-shadow: 0 20px 34px -16px rgba(215, 118, 111, 0.8);
}

.home-link:focus-visible {
  outline: 3px solid var(--mint-deep);
  outline-offset: 4px;
}

.home-link svg {
  width: 14px;
  height: 14px;
}

@media (max-width: 640px) {
  body { background-attachment: scroll; }
  .shell { width: min(100% - 32px, 1080px); padding-top: 38px; }
  .mark { width: 56px; height: 56px; }
  .search { flex: 1 1 100%; }
  .card { padding: 20px 20px 18px; border-radius: 22px; }
  .foot { flex-direction: column; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
    animation: none !important;
    transition: none !important;
  }
}
`;

function ambient() {
  return `
<div class="ambient" aria-hidden="true">
  <span class="blob blob-peach"></span>
  <span class="blob blob-mint"></span>
  <span class="blob blob-butter"></span>
</div>`;
}

function renderDocument({ title, description, bodyClass = '', content, script = '' }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="theme-color" content="#ffe7dc">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:type" content="website">
<link rel="icon" href="${escapeHtml(FAVICON)}">
<style>${STYLES}</style>
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>${ambient()}
${content}
${script ? `<script>${script}</script>\n` : ''}</body>
</html>
`;
}

const SEARCH_SCRIPT = `
(function () {
  var input = document.getElementById('artifact-filter');
  var cards = Array.prototype.slice.call(document.querySelectorAll('.gallery .card'));
  var empty = document.getElementById('no-results');
  if (!input || cards.length === 0) return;
  var hint = document.getElementById('list-hint');
  var total = cards.length;
  input.addEventListener('input', function () {
    var query = input.value.trim().toLowerCase();
    var shown = 0;
    cards.forEach(function (card) {
      var searchable = card.getAttribute('data-search') || '';
      var hit = !query || searchable.indexOf(query) !== -1;
      card.hidden = !hit;
      if (hit) shown += 1;
    });
    if (empty) empty.hidden = shown !== 0;
    if (hint) hint.textContent = query ? '显示 ' + shown + ' / ' + total + ' 件' : '每次构建自动更新';
  });
})();`;

/**
 * Render the gallery page from the discovered artifacts.
 */
export function renderIndex(artifacts) {
  const count = artifacts.length;
  const showSearch = count > SEARCH_THRESHOLD;

  const search = showSearch
    ? `
      <label class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5"/>
          <path d="m16 16 4.2 4.2"/>
        </svg>
        <span class="sr-only">筛选测试产物</span>
        <input id="artifact-filter" type="search" placeholder="搜搜标题、目录或文件名…" autocomplete="off" spellcheck="false">
      </label>`
    : '';

  const cards = artifacts
    .map((artifact, index) => {
      const searchable = [artifact.title, artifact.group, artifact.relativePath, artifact.description]
        .join(' ')
        .toLowerCase();
      const description = artifact.description
        ? `\n    <span class="card-desc">${escapeHtml(artifact.description)}</span>`
        : '';
      return `
  <a class="card" href="${escapeHtml(artifact.url)}" data-search="${escapeHtml(searchable)}">
    <span class="card-top">
      <span class="idx">${String(index + 1).padStart(2, '0')}</span>
      <span class="pill" title="${escapeHtml(artifact.group || '单独的小试验')}">${escapeHtml(artifact.group || '小试验')}</span>
    </span>
    <span class="card-title">${escapeHtml(artifact.title)}</span>${description}
    <span class="card-foot">
      <span class="file">
        <span class="file-name" title="${escapeHtml(artifact.fileName)}">${escapeHtml(artifact.fileName)}</span>
        <span class="size">${escapeHtml(formatBytes(artifact.size))}</span>
      </span>
      <span class="open">打开 ${ARROW.trim()}</span>
    </span>
  </a>`;
    })
    .join('\n');

  const gallery =
    count === 0
      ? `
  <section class="empty" aria-label="空产物列表">
    <span class="empty-face" aria-hidden="true">🍑</span>
    <h2>这里还空空的</h2>
    <p>把测试产物放进 <code>public/</code>，再构建一次，它就会出现在这里啦。</p>
  </section>`
      : `
  <section class="gallery" aria-label="测试产物列表">${cards}
  </section>
  <p class="no-results" id="no-results" hidden>没有找到匹配的产物，换个关键词再试试吧。</p>`;

  const content = `<main class="shell">
  <header class="hero">
    <div class="hero-head">
      ${PEACH_MARK.trim()}
      <div>
        <p class="eyebrow">model tests · 模型测试产物</p>
        <h1>模型测试产物</h1>
      </div>
    </div>
    <p class="lede">模型们认真做过的小东西，都收在这里啦。点点看，每一件都能直接打开。</p>
    <div class="meta-row">
      <p class="counts">
        <span class="count">共 <strong>${count}</strong> 件产物</span>
        <span class="sep" aria-hidden="true">·</span>
        <span class="hint" id="list-hint">${count === 0 ? '等待第一件小作品' : '每次构建自动更新'}</span>
      </p>${search}
    </div>
  </header>${gallery}
  <footer class="foot">
    <span>本页在构建时扫描 <code>public/</code> 自动生成，不需要手动维护索引。</span>
    <span class="sweet">慢慢更新中 · 每一件都算数</span>
  </footer>
</main>`;

  return renderDocument({
    title: '模型测试产物 · Model Tests',
    description: `奈月的模型测试产物合集${count ? `，共 ${count} 件，点开就能看` : ''}。`,
    content,
    script: showSearch ? SEARCH_SCRIPT : '',
  });
}

/**
 * Render the 404 page served by Workers static assets.
 */
export function renderNotFound() {
  const content = `<main class="shell lost-shell">
  <section class="lost-card">
    ${PEACH_MARK.trim()}
    <p class="code" aria-hidden="true">404</p>
    <h1>这一页好像藏起来了</h1>
    <p class="lede">可能是地址写错了，也可能这件产物已经搬走啦。</p>
    <a class="home-link" href="/">回到小试验场 ${ARROW.trim()}</a>
  </section>
</main>`;

  return renderDocument({
    title: '404 · 模型测试产物',
    description: '没有找到这一页，回到模型测试产物的小试验场看看吧。',
    bodyClass: 'lost',
    content,
  });
}

/**
 * Copy public/ to dist/ and generate dist/index.html and dist/404.html.
 */
export async function buildSite({
  publicDir = DEFAULT_PUBLIC_DIR,
  distDir = DEFAULT_DIST_DIR,
} = {}) {
  let publicStat;
  try {
    publicStat = await stat(publicDir);
  } catch {
    throw new Error(
      `Source directory not found: ${publicDir}. Put shareable artifacts under public/.`,
    );
  }
  if (!publicStat.isDirectory()) {
    throw new Error(`Source path is not a directory: ${publicDir}`);
  }

  const files = await listFiles(publicDir);
  const reserved = files.filter((file) => RESERVED_ROOT_FILES.has(file.toLowerCase()));
  if (reserved.length > 0) {
    throw new Error(
      `Reserved path(s) in public/: ${reserved.join(', ')}. index.html and 404.html are generated by the build.`,
    );
  }

  const planned = files.map((relativePath) => ({
    relativePath,
    url: artifactUrl(relativePath),
  }));
  const owners = new Map();
  for (const entry of planned) {
    const previous = owners.get(entry.url);
    if (previous) {
      throw new Error(
        `URL collision: public/${previous} and public/${entry.relativePath} would both be served at /${entry.url}. Rename one of them.`,
      );
    }
    owners.set(entry.url, entry.relativePath);
  }

  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });

  const artifacts = [];
  for (const { relativePath, url } of planned) {
    const source = path.join(publicDir, ...relativePath.split('/'));
    const destination = path.join(distDir, ...relativePath.split('/'));
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);

    if (!HTML_EXTENSIONS.has(path.extname(relativePath).toLowerCase())) continue;

    const [html, fileStat] = await Promise.all([readFile(source, 'utf8'), stat(source)]);
    const fileName = path.posix.basename(relativePath);
    const directory = path.posix.dirname(relativePath);
    const { title, description } = extractMetadata(html, fileName);

    artifacts.push({
      relativePath,
      url,
      fileName,
      group: directory === '.' ? '' : directory,
      title,
      description,
      size: fileStat.size,
    });
  }

  artifacts.sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath, 'en', { numeric: true, sensitivity: 'base' }),
  );

  await Promise.all([
    writeFile(path.join(distDir, 'index.html'), renderIndex(artifacts), 'utf8'),
    writeFile(path.join(distDir, '404.html'), renderNotFound(), 'utf8'),
  ]);

  return { artifacts, files, distDir };
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  buildSite()
    .then(({ artifacts, files, distDir }) => {
      console.log(`Collected ${artifacts.length} artifact(s) from public/ (${files.length} file(s) copied).`);
      for (const artifact of artifacts) {
        console.log(`  • ${artifact.title} — ${artifact.relativePath} (${formatBytes(artifact.size)})`);
      }
      console.log(`Generated ${path.relative(REPO_ROOT, path.join(distDir, 'index.html'))} and 404.html`);
    })
    .catch((error) => {
      console.error(`Build failed: ${error.message}`);
      process.exitCode = 1;
    });
}
