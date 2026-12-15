#!/usr/bin/env node
/**
 * Build the static site from public/.
 *
 * Every file under public/ is copied to dist/ as-is. dist/index.html is a
 * plain directory listing of public/ generated from the filesystem at build
 * time: no manual index, no hardcoded entries.
 */
import { copyFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(HERE, '..');
export const DEFAULT_PUBLIC_DIR = path.join(REPO_ROOT, 'public');
export const DEFAULT_DIST_DIR = path.join(REPO_ROOT, 'dist');

const RESERVED_ROOT_FILES = new Set(['index.html', 'index.htm', '404.html', '404.htm']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const COLLATOR = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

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
 * "auto-trailing-slash" HTML handling.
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

const STYLES = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 24px;
  background: #fff;
  color: #111;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 14px;
  line-height: 1.6;
}
main { max-width: 960px; }
h1 {
  margin: 0 0 16px;
  font-size: 1.05rem;
  font-weight: 600;
}
table {
  width: 100%;
  border-collapse: collapse;
}
th, td {
  padding: 5px 8px;
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}
thead th {
  border-bottom: 1px solid #999;
  font-weight: 600;
}
tbody tr { border-bottom: 1px solid #eee; }
.size-col {
  width: 1%;
  text-align: right;
  white-space: nowrap;
  color: #555;
}
.indent {
  display: inline-block;
  height: 1px;
  vertical-align: middle;
}
.dir-name { font-weight: 600; }
a {
  color: #0645ad;
  text-decoration: none;
}
a:hover { text-decoration: underline; }
a:focus-visible { outline: 2px solid #0645ad; outline-offset: 2px; }
.empty { margin: 12px 0; color: #555; }
p { margin: 8px 0; }
@media (max-width: 480px) {
  body { padding: 16px; }
  th, td { padding: 5px 4px; }
}
`;

function renderDocument({ title, content }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head>
<body>
${content}
</body>
</html>
`;
}

function buildTree(entries) {
  const root = { directories: new Map(), files: [] };
  for (const entry of entries) {
    const segments = entry.relativePath.split('/');
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      let child = node.directories.get(segment);
      if (!child) {
        child = { directories: new Map(), files: [] };
        node.directories.set(segment, child);
      }
      node = child;
    }
    node.files.push(entry);
  }
  return root;
}

function indent(width) {
  return `<span class="indent" style="width: ${width}rem"></span>`;
}

function renderTree(node, depth) {
  const rows = [];

  const directories = [...node.directories.entries()].sort(([a], [b]) => COLLATOR.compare(a, b));
  for (const [name, child] of directories) {
    rows.push(
      `      <tr class="dir">\n        <td colspan="2">${indent(depth * 1.5)}<span class="dir-name">${escapeHtml(name)}/</span></td>\n      </tr>`,
    );
    rows.push(renderTree(child, depth + 1));
  }

  const files = [...node.files].sort((a, b) => COLLATOR.compare(a.fileName, b.fileName));
  for (const entry of files) {
    rows.push(
      `      <tr class="file">\n        <td>${indent(depth * 1.5)}<a href="${escapeHtml(entry.url)}">${escapeHtml(entry.fileName)}</a></td>\n        <td class="size-col">${escapeHtml(formatBytes(entry.size))}</td>\n      </tr>`,
    );
  }

  return rows.filter(Boolean).join('\n');
}

/**
 * Render the directory listing for public/.
 */
export function renderIndex(entries) {
  const listing =
    entries.length === 0
      ? '<p class="empty">目录为空。</p>'
      : `<table>
    <thead>
      <tr><th scope="col">名称</th><th scope="col" class="size-col">大小</th></tr>
    </thead>
    <tbody>
${renderTree(buildTree(entries), 0)}
    </tbody>
  </table>`;

  const content = `<main>
  <h1>Index of /public</h1>
  ${listing}
</main>`;

  return renderDocument({ title: 'Index of /public', content });
}

/**
 * Render the 404 page served by Workers static assets.
 */
export function renderNotFound() {
  const content = `<main>
  <h1>404 Not Found</h1>
  <p>找不到这个地址。</p>
  <p><a href="/">返回 /public</a></p>
</main>`;

  return renderDocument({ title: '404 Not Found', content });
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

  const entries = [];
  for (const { relativePath, url } of planned) {
    const source = path.join(publicDir, ...relativePath.split('/'));
    const destination = path.join(distDir, ...relativePath.split('/'));
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
    const fileStat = await stat(source);

    entries.push({
      relativePath,
      url,
      fileName: path.posix.basename(relativePath),
      size: fileStat.size,
    });
  }

  entries.sort((a, b) => COLLATOR.compare(a.relativePath, b.relativePath));

  await Promise.all([
    writeFile(path.join(distDir, 'index.html'), renderIndex(entries), 'utf8'),
    writeFile(path.join(distDir, '404.html'), renderNotFound(), 'utf8'),
  ]);

  return { entries, files, distDir };
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  buildSite()
    .then(({ entries, files, distDir }) => {
      console.log(`Indexed ${entries.length} file(s) from public/ (${files.length} file(s) copied).`);
      for (const entry of entries) {
        console.log(`  ${entry.relativePath} (${formatBytes(entry.size)})`);
      }
      console.log(`Generated ${path.relative(REPO_ROOT, path.join(distDir, 'index.html'))} and 404.html`);
    })
    .catch((error) => {
      console.error(`Build failed: ${error.message}`);
      process.exitCode = 1;
    });
}
