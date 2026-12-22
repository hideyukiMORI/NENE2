#!/usr/bin/env node
// Build the old GitHub Pages site as redirect pages to the documentation's home on ayane.co.jp.
// One page per Markdown file, so no site generator is needed: every old URL sends the reader
// (and search engines, via canonical + immediate refresh) to the same page under ayane.co.jp.
//
//   node pages-redirect.mjs <srcDir> <slug> <oldBase> <outDir>
//     srcDir   Markdown source folder (e.g. docs)
//     slug     product folder on ayane.co.jp (e.g. nene2)
//     oldBase  path the old site was served under ('/NENE2/' on github.io, '/' on a custom domain)
//     outDir   folder to write the site to (uploaded as the Pages artifact)
// A custom domain in <srcDir>/public/CNAME is kept.
//
// New URLs: English /en/docs/<slug>/, Japanese /docs/<slug>/, other locales /<lang>/docs/<slug>/.
import fs from 'node:fs'
import path from 'node:path'

const [src, slug, oldBase = '/', out] = process.argv.slice(2)
if (!src || !slug || !out) {
  console.error('usage: pages-redirect.mjs <srcDir> <slug> <oldBase> <outDir>')
  process.exit(2)
}
const ORIGIN = 'https://ayane.co.jp'
// Old locale folder -> ayane.co.jp language folder ('' = Japanese at the site root)
const LANGS = { ja: '', fr: 'fr', zh: 'zh-hans', de: 'de', 'pt-br': 'pt-br' }

function newUrl(rel) {
  // rel: page path relative to the old site root, e.g. 'ja/howto/x.html' or 'index.html'
  const [first, ...rest] = rel.split('/')
  const inLocale = Object.hasOwn(LANGS, first)
  const lang = inLocale ? LANGS[first] : 'en'
  const tail = (inLocale ? rest.join('/') : rel).replace(/(^|\/)index\.html$/, '$1')
  return `${ORIGIN}${lang ? `/${lang}` : ''}/docs/${slug}/${tail}`
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
function page(to) {
  const u = esc(to)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved to ayane.co.jp</title>
<link rel="canonical" href="${u}">
<meta http-equiv="refresh" content="0; url=${u}">
<script>location.replace(${JSON.stringify(to)} + location.hash)</script>
</head>
<body>
<p>This documentation has moved to <a href="${u}">${u}</a>.</p>
</body>
</html>
`
}

function walk(dir, base = dir) {
  const found = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!(dir === base && e.name === 'public') && !e.name.startsWith('.')) found.push(...walk(p, base))
    } else found.push(path.relative(base, p).split(path.sep).join('/'))
  }
  return found
}

const pages = walk(src)
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.replace(/\.md$/, '.html'))
  .filter((f) => f !== '404.html')

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, '.nojekyll'), '')
const cnameFile = path.join(src, 'public', 'CNAME')
const cname = fs.existsSync(cnameFile) ? fs.readFileSync(cnameFile, 'utf8').trim() : ''
if (cname) fs.writeFileSync(path.join(out, 'CNAME'), cname + '\n')

for (const rel of pages) {
  const file = path.join(out, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, page(newUrl(rel)))
}

// Unknown paths (GitHub Pages serves 404.html): map the requested path the same way in the browser.
const base = oldBase.endsWith('/') ? oldBase : oldBase + '/'
fs.writeFileSync(
  path.join(out, '404.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved to ayane.co.jp</title>
<script>
(function () {
  var langs = ${JSON.stringify(LANGS)};
  var p = location.pathname;
  var base = ${JSON.stringify(base)};
  if (p.indexOf(base) === 0) p = p.slice(base.length); else p = p.replace(/^\\//, '');
  var parts = p.split('/');
  var lang = 'en';
  if (Object.prototype.hasOwnProperty.call(langs, parts[0])) { lang = langs[parts[0]]; parts.shift(); }
  var tail = parts.join('/');
  if (tail && !/\\/$/.test(tail) && !/\\.[a-z0-9]+$/i.test(tail)) tail += '.html';
  location.replace(${JSON.stringify(ORIGIN)} + (lang ? '/' + lang : '') + '/docs/${slug}/' + tail + location.hash);
})();
</script>
</head>
<body>
<p>This documentation has moved to <a href="${ORIGIN}/en/docs/${slug}/">${ORIGIN}/en/docs/${slug}/</a>.</p>
</body>
</html>
`,
)
console.log(`pages-redirect: ${pages.length} pages -> ${ORIGIN}/…/docs/${slug}/${cname ? ` (CNAME ${cname})` : ''}`)
