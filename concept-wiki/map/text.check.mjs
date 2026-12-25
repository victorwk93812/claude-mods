// Checks how Markdown is drawn: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { renderMarkdown, slug } from './text.mjs'

// Just enough of a document to see what was built.
const escape = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const doc = {
  createElement: tag => {
    const el = { tag, inside: [], on: {}, append: (...more) => el.inside.push(...more), addEventListener: (name, fn) => { el.on[name] = fn } }
    return el
  },
}
const html = one =>
  typeof one === 'string'
    ? escape(one)
    : `<${one.tag}${one.href ? ` href="${escape(one.href)}"` : ''}>${one.inside.map(html).join('')}</${one.tag}>`
const pressed = []
const draw = text =>
  renderMarkdown(text, doc, term => (slug(term) === 'mutex' ? { press: () => pressed.push(term) } : undefined)).map(html).join('')

test('Markdown becomes elements', () => {
  assert.equal(draw('# A *b*\n\none **two** `x < y`\nthree'), '<h3>A <em>b</em></h3><p>one <strong>two</strong> <code>x &#60; y</code>\nthree</p>')
  assert.equal(draw('- a\n  - b\n\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
  assert.equal(draw('1. a\n\n   ```js\n   x\n\n   y\n   ```\n2. b'), '<ol><li>a<pre><code>x\n\ny</code></pre></li><li>b</li></ol>')
  assert.equal(draw('```\n**a** [[Mutex]]\n'), '<pre><code>**a** [[Mutex]]\n</code></pre>')
  assert.equal(draw('> q\n\nsnake_case_name 2 * 3 * 4'), '<blockquote><p>q</p></blockquote><p>snake_case_name 2 * 3 * 4</p>')
  assert.equal(draw('see https://a.example/x.'), '<p>see <a href="https://a.example/x">https://a.example/x</a>.</p>')
  assert.equal(draw('[**a**](http://a.example)'), '<p><a href="http://a.example/"><strong>a</strong></a></p>')
})

test('only a known term is a button', () => {
  assert.equal(draw('[[Mutex|locks]] and [[Other]]'), '<p><button>locks</button> and Other</p>')
  const [p] = renderMarkdown('[[Mutex]]', doc, term => ({ press: () => pressed.push(term), isNew: true }))
  assert.equal(p.inside[0].className, 'term is-new')
  p.inside[0].on.click()
  assert.deepEqual(pressed, ['Mutex'])
})

test('hostile text stays text', () => {
  for (const text of ['<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '"><svg onload=alert(1)>']) {
    assert.equal(draw(text), `<p>${escape(text)}</p>`)
  }
  for (const address of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', '/ask']) {
    assert.ok(!draw(`[a](${address})`).includes('<a'), address)
  }
  assert.equal(draw('[<img onerror=x>](https://a.example/"onclick="x)'), '<p><a href="https://a.example/%22onclick=%22x">&#60;img onerror=x&#62;</a></p>')
})

test('text made to be slow or deep is drawn in good time', () => {
  const from = Date.now()
  for (const piece of ['*', '**a', '[', '[[', '`', '_a ', '> ', '- ', '[a](', '  - a\n', '\n> - ', 'https://a']) draw(piece.repeat(20_000))
  assert.ok(Date.now() - from < 10_000, `${Date.now() - from} ms`)
})

test('a reply cut off anywhere is drawn, and lets nothing through', () => {
  const whole = '# T\n\n1. a **b** [x](https://a.example)\n   ```js\n   <img src=x onerror=alert(1)>\n   ```\n> [y](javascript:alert(1)) <script>alert(1)</script> [[Mutex|m]] `c`\n\n- _z_'
  for (let i = 0; i <= whole.length; i++) {
    const got = draw(whole.slice(0, i))
    assert.ok(!/<(img|script)|javascript:[^<]*">/.test(got), got)
  }
})
