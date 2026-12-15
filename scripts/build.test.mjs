import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSite, escapeHtml, formatBytes, renderIndex } from './build.mjs';

async function withTempSite(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'model-tests-build-'));
  const publicDir = path.join(root, 'public');
  const distDir = path.join(root, 'dist');
  await mkdir(publicDir, { recursive: true });
  try {
    await run({ root, publicDir, distDir });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function put(baseDir, relativePath, content) {
  const file = path.join(baseDir, ...relativePath.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

async function missing(file) {
  await assert.rejects(access(file), { code: 'ENOENT' });
}

test('escapes markup in generated listing', () => {
  const html = renderIndex([
    {
      relativePath: 'demo.html',
      url: 'demo',
      fileName: '<script>alert("x")</script>.html',
      size: 12,
    },
    {
      relativePath: '<img src=x>/note.txt',
      url: '%3Cimg%20src%3Dx%3E/note.txt',
      fileName: 'note.txt',
      size: 3,
    },
  ]);

  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;.html'));
  assert.ok(!html.includes('<script>alert("x")</script>'));
  assert.ok(html.includes('&lt;img src=x&gt;/'));
  assert.ok(!html.includes('<img src=x>'));
  assert.ok(html.includes('<h1>Index of /public</h1>'));
});

test('escapes markup and formats byte sizes', () => {
  assert.equal(
    escapeHtml('<a href="x">\'&\'</a>'),
    '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
  );
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(746589), '729 KB');
  assert.equal(formatBytes(1024 * 1024 * 1.5), '1.5 MB');
});

test('lists public/ as a directory tree and copies files', async () => {
  await withTempSite(async ({ root, publicDir, distDir }) => {
    await put(publicDir, 'alpha/a.html', '<title>Alpha &amp; Friends</title><p>hello</p>');
    await put(publicDir, 'alpha/pixel.bin', Buffer.from([0, 1, 2, 255]));
    await put(publicDir, 'beta/cool-demo.html', '<meta name="description" content="Second demo">');
    await put(publicDir, 'gamma/deep/第二 个.htm', '<TITLE>Gamma</TITLE>');
    await put(publicDir, 'root-file.txt', 'root');
    await put(publicDir, '.DS_Store', 'ignored');
    await put(root, 'dist/stale.txt', 'should be removed');
    await mkdir(path.join(distDir, 'old'), { recursive: true });
    await put(distDir, 'old/stale.html', 'should be removed too');

    const result = await buildSite({ publicDir, distDir });

    assert.equal(result.entries.length, 5);
    assert.equal(result.files.length, 5);
    assert.deepEqual(
      result.entries.map((entry) => entry.relativePath),
      [
        'alpha/a.html',
        'alpha/pixel.bin',
        'beta/cool-demo.html',
        'gamma/deep/第二 个.htm',
        'root-file.txt',
      ],
    );
    assert.deepEqual(
      result.entries.map((entry) => entry.url),
      [
        'alpha/a',
        'alpha/pixel.bin',
        'beta/cool-demo',
        'gamma/deep/%E7%AC%AC%E4%BA%8C%20%E4%B8%AA',
        'root-file.txt',
      ],
    );

    const index = await readFile(path.join(distDir, 'index.html'), 'utf8');
    const notFound = await readFile(path.join(distDir, '404.html'), 'utf8');

    assert.ok(index.includes('<h1>Index of /public</h1>'));
    assert.ok(index.includes('<th scope="col">名称</th>'));
    assert.ok(index.includes('<a href="alpha/a">a.html</a>'));
    assert.ok(index.includes('href="alpha/pixel.bin"'));
    assert.ok(index.includes('href="beta/cool-demo"'));
    assert.ok(index.includes('<a href="gamma/deep/%E7%AC%AC%E4%BA%8C%20%E4%B8%AA">第二 个.htm</a>'));
    assert.ok(index.includes('<a href="root-file.txt">root-file.txt</a>'));
    assert.ok(index.includes('<span class="dir-name">alpha/</span>'));
    assert.ok(index.includes('<span class="dir-name">deep/</span>'));
    assert.ok(index.includes('<td class="size-col">4 B</td>'));
    assert.ok(index.indexOf('alpha/') < index.indexOf('beta/'));
    assert.ok(index.indexOf('beta/') < index.indexOf('gamma/'));
    assert.ok(index.indexOf('gamma/') < index.indexOf('deep/'));
    assert.ok(index.indexOf('deep/') < index.indexOf('第二 个.htm'));
    assert.ok(!/<script\b/i.test(index));
    assert.ok(!/<link\b/i.test(index));
    assert.ok(!index.includes('class="card"'));
    assert.ok(!index.includes('artifact-filter'));
    assert.ok(notFound.includes('<h1>404 Not Found</h1>'));
    assert.ok(notFound.includes('href="/"'));
    assert.ok(!/<script\b/i.test(notFound));

    assert.deepEqual(
      await readFile(path.join(distDir, 'alpha', 'pixel.bin')),
      Buffer.from([0, 1, 2, 255]),
    );
    assert.equal(
      await readFile(path.join(distDir, 'alpha', 'a.html'), 'utf8'),
      '<title>Alpha &amp; Friends</title><p>hello</p>',
    );
    assert.equal(await readFile(path.join(distDir, 'root-file.txt'), 'utf8'), 'root');
    await missing(path.join(distDir, 'stale.txt'));
    await missing(path.join(distDir, 'old', 'stale.html'));
    await missing(path.join(distDir, '.DS_Store'));
  });
});

test('maps files to clean canonical URLs, including folder indexes', async () => {
  await withTempSite(async ({ publicDir, distDir }) => {
    await put(publicDir, 'one/page.html', '<title>Page</title>');
    await put(publicDir, 'site/index.html', '<title>Site</title>');
    await put(publicDir, 'site/app.js', 'console.log("site");');

    const result = await buildSite({ publicDir, distDir });
    assert.deepEqual(
      result.entries.map((entry) => [entry.relativePath, entry.url]),
      [
        ['one/page.html', 'one/page'],
        ['site/app.js', 'site/app.js'],
        ['site/index.html', 'site/'],
      ],
    );

    const index = await readFile(path.join(distDir, 'index.html'), 'utf8');
    assert.ok(index.includes('<a href="one/page">page.html</a>'));
    assert.ok(index.includes('<a href="site/app.js">app.js</a>'));
    assert.ok(index.includes('<a href="site/">index.html</a>'));
    assert.ok(index.includes('<span class="dir-name">site/</span>'));
    await access(path.join(distDir, 'site', 'app.js'));
  });
});

test('rejects files that would collide at the same public URL', async () => {
  await withTempSite(async ({ publicDir, distDir }) => {
    await put(publicDir, 'same.html', '<title>One</title>');
    await put(publicDir, 'same.htm', '<title>Two</title>');
    await assert.rejects(
      buildSite({ publicDir, distDir }),
      /URL collision: public\/same\.htm and public\/same\.html/,
    );
  });
});

test('builds an empty directory listing', async () => {
  await withTempSite(async ({ publicDir, distDir }) => {
    const result = await buildSite({ publicDir, distDir });
    assert.equal(result.entries.length, 0);

    const index = await readFile(path.join(distDir, 'index.html'), 'utf8');
    assert.ok(index.includes('<h1>Index of /public</h1>'));
    assert.ok(index.includes('目录为空。'));
    assert.ok(!index.includes('<table'));
    assert.ok(!/<script\b/i.test(index));
    await access(path.join(distDir, '404.html'));
  });
});

test('refuses reserved output paths and a missing source directory', async () => {
  await withTempSite(async ({ publicDir, distDir }) => {
    await put(publicDir, 'index.html', 'handwritten');
    await assert.rejects(
      buildSite({ publicDir, distDir }),
      /Reserved path\(s\) in public\/: index\.html/,
    );
  });

  await withTempSite(async ({ root, distDir }) => {
    await assert.rejects(
      buildSite({ publicDir: path.join(root, 'nope'), distDir }),
      /Source directory not found/,
    );
  });
});