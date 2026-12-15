import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildSite,
  decodeEntities,
  escapeHtml,
  extractMetadata,
  formatBytes,
  renderIndex,
} from './build.mjs';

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

test('extracts a title and a meta description with entities', () => {
  const html = [
    '<!doctype html><html><head>',
    '<title> 雨夜 &amp; 桃子 <span>小铺</span> </title>',
    '<meta content="一个 &quot;软乎乎&quot; 的测试 &amp; 小作品" name="description">',
    '</head></html>',
  ].join('');

  assert.deepEqual(extractMetadata(html, 'fallback.html'), {
    title: '雨夜 & 桃子 小铺',
    description: '一个 "软乎乎" 的测试 & 小作品',
  });
});

test('falls back to a readable file name when title is missing', () => {
  assert.deepEqual(extractMetadata('<main>no title here</main>', 'my_cool-test.html'), {
    title: 'my cool test',
    description: '',
  });
  assert.equal(extractMetadata('<title>   </title>', '空标题.htm').title, '空标题');
});

test('escapes markup and decodes entities safely', () => {
  assert.equal(
    escapeHtml('<a href="x">\'&\'</a>'),
    '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
  );
  assert.equal(decodeEntities('&#x4e03;&#19971; &amp; &lt;b&gt;'), '七七 & <b>');
  assert.equal(decodeEntities('&#x110000; &#xD800; &unknown;'), '&#x110000; &#xD800; &unknown;');
});

test('formats byte sizes', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(746589), '729 KB');
  assert.equal(formatBytes(1024 * 1024 * 1.5), '1.5 MB');
});

test('escapes artifact metadata in generated cards', () => {
  const html = renderIndex([
    {
      relativePath: 'demo.html',
      url: 'demo.html',
      fileName: 'demo.html',
      group: '',
      title: '<script>alert("x")</script>',
      description: 'A & B "quoted" <b>bold</b>',
      size: 12,
    },
  ]);

  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>alert("x")</script>'));
  assert.ok(html.includes('A &amp; B &quot;quoted&quot; &lt;b&gt;bold&lt;/b&gt;'));
  assert.ok(html.includes('href="demo.html"'));
  assert.ok(!html.includes('id="artifact-filter"'));
});

test('discovers artifacts, copies assets, and generates index and 404', async () => {
  await withTempSite(async ({ root, publicDir, distDir }) => {
    await put(publicDir, 'alpha/a.html', '<title>Alpha &amp; Friends</title><p>hello</p>');
    await put(publicDir, 'alpha/pixel.bin', Buffer.from([0, 1, 2, 255]));
    await put(publicDir, 'beta/cool-demo.html', '<meta name="description" content="Second demo">');
    await put(publicDir, 'gamma/deep/第二 个.htm', '<TITLE>Gamma</TITLE>');
    await put(publicDir, '.DS_Store', 'ignored');
    await put(root, 'dist/stale.txt', 'should be removed');
    await mkdir(path.join(distDir, 'old'), { recursive: true });
    await put(distDir, 'old/stale.html', 'should be removed too');

    const result = await buildSite({ publicDir, distDir });

    assert.equal(result.artifacts.length, 3);
    assert.deepEqual(
      result.artifacts.map((artifact) => artifact.relativePath),
      ['alpha/a.html', 'beta/cool-demo.html', 'gamma/deep/第二 个.htm'],
    );
    assert.deepEqual(
      result.artifacts.map((artifact) => artifact.title),
      ['Alpha & Friends', 'cool demo', 'Gamma'],
    );
    assert.equal(result.artifacts[0].group, 'alpha');
    assert.equal(result.artifacts[2].group, 'gamma/deep');
    assert.equal(result.files.length, 4);

    const index = await readFile(path.join(distDir, 'index.html'), 'utf8');
    const notFound = await readFile(path.join(distDir, '404.html'), 'utf8');

    assert.ok(index.includes('共 <strong>3</strong> 件产物'));
    assert.ok(index.includes('id="artifact-filter"'));
    assert.ok(index.includes('href="alpha/a"'));
    assert.ok(index.includes('href="beta/cool-demo"'));
    assert.ok(index.includes('href="gamma/deep/%E7%AC%AC%E4%BA%8C%20%E4%B8%AA"'));
    assert.ok(index.includes('>alpha</span>'));
    assert.ok(index.includes('>gamma/deep</span>'));
    assert.ok(index.includes('Second demo'));
    assert.ok(notFound.includes('>404</p>'));
    assert.ok(notFound.includes('href="/"'));

    assert.deepEqual(
      await readFile(path.join(distDir, 'alpha', 'pixel.bin')),
      Buffer.from([0, 1, 2, 255]),
    );
    assert.equal(
      await readFile(path.join(distDir, 'alpha', 'a.html'), 'utf8'),
      '<title>Alpha &amp; Friends</title><p>hello</p>',
    );
    await missing(path.join(distDir, 'stale.txt'));
    await missing(path.join(distDir, 'old', 'stale.html'));
    await missing(path.join(distDir, '.DS_Store'));
  });
});

test('maps artifacts to clean canonical URLs, including folder indexes', async () => {
  await withTempSite(async ({ publicDir, distDir }) => {
    await put(publicDir, 'one/page.html', '<title>Page</title>');
    await put(publicDir, 'site/index.html', '<title>Site</title>');
    await put(publicDir, 'site/app.js', 'console.log("site");');

    const result = await buildSite({ publicDir, distDir });
    assert.deepEqual(
      result.artifacts.map((artifact) => [artifact.relativePath, artifact.url]),
      [
        ['one/page.html', 'one/page'],
        ['site/index.html', 'site/'],
      ],
    );

    const index = await readFile(path.join(distDir, 'index.html'), 'utf8');
    assert.ok(index.includes('href="one/page"'));
    assert.ok(index.includes('href="site/"'));
    assert.ok(index.includes('>site</span>'));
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

test('builds a friendly empty gallery', async () => {
  await withTempSite(async ({ publicDir, distDir }) => {
    const result = await buildSite({ publicDir, distDir });
    assert.equal(result.artifacts.length, 0);

    const index = await readFile(path.join(distDir, 'index.html'), 'utf8');
    assert.ok(index.includes('这里还空空的'));
    assert.ok(index.includes('共 <strong>0</strong> 件产物'));
    assert.ok(!index.includes('class="gallery"'));
    assert.ok(!index.includes('id="artifact-filter"'));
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
