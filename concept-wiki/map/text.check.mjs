// Checks how Markdown is drawn: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { documentOf, htmlOf } from './check/dom.mjs'
import { renderBlocks, renderMarkdown, settled, slug } from './text.mjs'

const doc = documentOf()
const escape = text => htmlOf(text)
const pressed = []
const openTerm = term => (slug(term) === 'mutex' ? { press: () => pressed.push(term) } : undefined)
const elements = text => renderMarkdown(text, doc, openTerm)
const draw = text => elements(text).map(one => htmlOf(one)).join('')
/** A piece of code as it is drawn, `inside` as markup. */
const code = (label, inside) => `<div><div><span>${label}</span></div><pre><code>${inside}</code></pre></div>`

test('Markdown becomes elements', () => {
  assert.equal(draw('# A *b*\n\none **two** `x < y`\nthree'), '<h3>A <em>b</em></h3><p>one <strong>two</strong> <code>x &#60; y</code>\nthree</p>')
  assert.equal(draw('- a\n  - b\n\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
  assert.equal(draw('1. a\n\n   ```js\n   x\n\n   y\n   ```\n2. b'), `<ol><li>a${code('JavaScript', 'x\n\ny')}</li><li>b</li></ol>`)
  assert.equal(draw('```\n**a** [[Mutex]]\n'), code('Text', '**a** [[Mutex]]\n'))
  assert.equal(draw('> q\n\nsnake_case_name 2 * 3 * 4'), '<blockquote><p>q</p></blockquote><p>snake_case_name 2 * 3 * 4</p>')
  assert.equal(draw('***a*** **b *c*** ****'), '<p><strong><em>a</em></strong> <strong>b <em>c</em></strong> ****</p>')
  assert.equal(draw('see https://a.example/x.'), '<p>see <a href="https://a.example/x">https://a.example/x</a>.</p>')
  assert.equal(draw('[**a**](http://a.example)'), '<p><a href="http://a.example/"><strong>a</strong></a></p>')
})

test('only a known term is a button', () => {
  assert.equal(draw('[[Mutex|locks]] and [[Other]]'), '<p><button>locks</button> and Other</p>')
  const [p] = renderMarkdown('[[Mutex]]', doc, term => ({ press: () => pressed.push(term), isNew: true }))
  assert.equal(p.kids[0].className, 'term is-new')
  p.kids[0].on.click()
  assert.deepEqual(pressed, ['Mutex'])
})

test('tables, tasks and struck out text', () => {
  assert.equal(
    draw('| a | b | c |\n| :-- | :-: | --: |\n| `x | y` | **b** \\| c |\n| 1 | 2 | 3 | 4 |\n\nafter'),
    '<div><table><thead><tr><th>a</th><th>b</th><th>c</th></tr></thead><tbody><tr><td><code>x | y</code></td><td><strong>b</strong> | c</td><td></td></tr><tr><td>1</td><td>2</td><td>3</td></tr></tbody></table></div><p>after</p>',
  )
  assert.deepEqual(elements('a | b | c\n--- | :-: | --:\n1 | 2 | 3')[0].all('td').map(one => one.className), ['', 'is-middle', 'is-right'])
  assert.equal(draw('a | b\nc | d'), '<p>a | b\nc | d</p>')
  assert.equal(
    draw('- [x] done\n- [ ] not [[Mutex]]\n- [y] no'),
    '<ul><li><input checked="true"></input>done</li><li><input checked="false"></input>not <button>Mutex</button></li><li>[y] no</li></ul>',
  )
  assert.ok(elements('- [x] a')[0].all('input').every(one => one.disabled))
  assert.equal(draw('~~old~~ new, ~5 to ~6'), '<p><del>old</del> new, ~5 to ~6</p>')
})

test('math is shown as it was written, and nothing in it is a mark', () => {
  for (const [text, inside] of [
    ['$a_1 * b_2 * c$', 'a_1 * b_2 * c'], [String.raw`\(x_{i} [[y]]\)`, 'x_{i} [[y]]'], [String.raw`$|\psi\rangle$`, String.raw`|\psi\rangle`],
  ]) {
    const [p] = elements(`So ${text} it is.`)
    assert.deepEqual([p.textContent, p.kids[1].className, p.kids[1].textContent], [`So ${inside} it is.`, 'math', inside])
  }
  const [block, after] = elements(String.raw`$$
H = \sum_i a_i^* a_i
$$
after`)
  assert.deepEqual([block.className, block.textContent, after.textContent], ['math is-block', String.raw`H = \sum_i a_i^* a_i`, 'after'])
  // Money is no formula, and neither are a shell's variables.
  for (const text of ['It costs $5 or $6.', 'from $HOME to $PATH here']) assert.equal(draw(text), `<p>${text}</p>`)
  assert.equal(draw('`$a$`'), '<p><code>$a$</code></p>')
})

test('code has a head with its language and a button, and its colours as classes alone', () => {
  let copied
  const [{ el }] = renderBlocks('```rust\nlet a = "<b>";\n```', doc, openTerm, button => { copied = button })
  assert.equal(
    htmlOf(el, true),
    '<div class="code"><div class="code-head"><span>Rust</span><button class="copy">Copy</button></div><pre><code><span class="is-keyword">let</span> a = <span class="is-string">&#34;&#60;b&#62;&#34;</span>;</code></pre></div>',
  )
  const [button] = el.all('button')
  button.on.click({ currentTarget: button })
  assert.equal(copied, button)
  assert.equal(el.all('code')[0].textContent, 'let a = "<b>";')
})

test('each block says where in the text it begins, so that what follows can be drawn without it', () => {
  const text = '# A\n\none\ntwo\n\n- a\n\n- b\n\n```\nx\n```\n| a | b |\n|--|--|\n| 1 | 2 |'
  const blocks = renderBlocks(text, doc, openTerm)
  assert.deepEqual(blocks.map(one => text.slice(one.from, one.from + 3)), ['# A', 'one', '- a', '```', '| a'])
  for (const { from } of blocks) assert.ok(draw(text).endsWith(draw(text.slice(from))))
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

test('of an answer that is being written, no mark is shown that is only half there', () => {
  const whole = [
    '# The `lock`', '', 'A **mutex** is a *lock*, a ~~gate~~ [[Semaphore|kind of gate]] and [a page](https://a.example/x_y). It costs $5, $a_1 b$ too.', '',
    '1. **One** thing', '   - [x] done [[Mutex]]', '2. Two _more_', '', '> A `quote` of **bold *and* slanted** text', '',
    '```rust', 'let a = [[1]]; // **not** a mark', '```', '', '| a | b |', '| --- | :-: |', '| `x` | **y** |', '', '$$', 'x_1', '$$', '',
    'The end: https://a.example/path_a and snake_case_name.',
  ].join('\n')
  const reads = text => elements(text).filter(one => one.className !== 'code').map(one => one.textContent).join('\n')
  let longest = 0
  for (let i = 0; i <= whole.length; i++) {
    const shown = settled(whole.slice(0, i))
    const text = reads(shown)
    assert.ok(!/\*|~~|`|\[|\]|\$[a$]|^#|\|/m.test(text), `${JSON.stringify(whole.slice(0, i).slice(-30))} reads ${JSON.stringify(text.slice(-40))}`)
    longest = Math.max(longest, i - shown.length)
  }
  // And no more is held back than a link or the head of a table.
  assert.ok(longest < 60, `${longest}`)
  assert.equal(draw(settled(whole)), draw(whole))
})

test('what is to be held back is found in good time', () => {
  for (const piece of ['*', '**a', '[', '[[', '`', '_a ', '$', '$a ', '\\(', '[a](', '| ', '~', 'https://a', 'h', '\\']) {
    const from = performance.now()
    settled(piece.repeat(Math.ceil(100_000 / piece.length)))
    assert.ok(performance.now() - from < 1000, `${piece}: ${performance.now() - from} ms`)
  }
})
