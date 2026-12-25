// Checks the page's colours and what its style and markup say of each other: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import { page } from './page.mjs'

const style = await readFile(new URL('./page/style.css', import.meta.url), 'utf8')
const tokens = new Map([...style.matchAll(/^\s*--([\w-]+): light-dark\(oklch\(([^)]+)\), oklch\(([^)]+)\)\);/gm)].map(([, name, light, dark]) => [name, { light, dark }]))

/** How light a colour is to the eye, 0 to 1, as WCAG has it. */
function luminance(oklch) {
  const [l, c, h] = oklch.split(/\s+/).map(Number)
  const a = c * Math.cos(h * Math.PI / 180), b = c * Math.sin(h * Math.PI / 180)
  const [L, M, S] = [l + .3963377774 * a + .2158037573 * b, l - .1055613458 * a - .0638541728 * b, l - .0894841775 * a - 1.291485548 * b].map(one => one ** 3)
  const rgb = [4.0767416621 * L - 3.3077115913 * M + .2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - .3413193965 * S, -.0041960863 * L - .7034186147 * M + 1.707614701 * S]
  assert.ok(rgb.every(one => one > -.02 && one < 1.02), `${oklch} can't be shown on every screen: ${rgb}`)
  const [red, green, blue] = rgb.map(one => Math.max(0, Math.min(1, one)))
  return .2126 * red + .7152 * green + .0722 * blue
}
function contrast(one, two, theme) {
  const [high, low] = [one, two].map(name => luminance(tokens.get(name)[theme])).sort((a, b) => b - a)
  return (high + .05) / (low + .05)
}

test('all text can be read, on every ground it stands on, by day and by night', () => {
  const code = [...tokens.keys()].filter(name => name.startsWith('code-'))
  assert.equal(code.length, 7)
  const pairs = [
    ...['ink', 'soft', 'teal', 'amber', 'indigo'].flatMap(text => ['paper', 'sheet', 'well', 'wash'].map(ground => [text, ground])),
    ...[...code, 'soft'].map(text => [text, 'well']), ['on-teal', 'teal'],
  ]
  for (const theme of ['light', 'dark']) {
    for (const [text, ground] of pairs) {
      const got = contrast(text, ground, theme)
      assert.ok(got >= 4.5, `${text} on ${ground}, ${theme}: ${got.toFixed(2)}`)
    }
    // Dots and rings on the map are no text, and need less.
    for (const mark of ['teal', 'amber', 'indigo']) assert.ok(contrast(mark, 'paper', theme) >= 3)
  }
})

test('every token that is used is there, and each is used', () => {
  const made = new Set([...style.matchAll(/(?:^|[\s;{])--([\w-]+):/g)].map(([, name]) => name))
  const used = new Set([...page.matchAll(/var\(--([\w-]+)|'--([\w-]+)'/g)].map(([, a, b]) => a ?? b))
  assert.deepEqual([...used].filter(name => !made.has(name)), [])
  assert.deepEqual([...made].filter(name => !used.has(name)), [])
})

test('the page asks nothing of anywhere else, and has no style in its markup', () => {
  const [markup] = page.split('<script nonce="__NONCE__">\n')
  assert.ok(!/\sstyle=|\son[a-z]+=/.test(page.slice(page.indexOf('</style>'), page.lastIndexOf('<script'))))
  assert.ok(!/@import|url\(|@font-face/.test(style))
  assert.deepEqual([...markup.matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map(([, to]) => to), ['/icon.svg', '/manifest.webmanifest'])
  assert.match(style, /prefers-reduced-motion: reduce/)
})

test('the script finds what the markup names, and each name is there once', () => {
  const at = page.lastIndexOf('<script nonce')
  const names = [...page.slice(0, at).matchAll(/\sid="([^"]+)"/g)].map(([, name]) => name)
  assert.equal(new Set(names).size, names.length)
  for (const [, name] of page.slice(at).matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(names.includes(name), name)
  for (const [, name] of page.slice(0, at).matchAll(/href="#(s-[\w-]+)"/g)) assert.ok(names.includes(name), name)
  assert.equal(page.slice(at).split('</script>').length, 2)
})
