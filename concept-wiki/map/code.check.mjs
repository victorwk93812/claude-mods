// Checks how code is told apart: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { documentOf, htmlOf } from './check/dom.mjs'
import { readCode, tokenNodes } from './code.mjs'

/** The pieces of one kind. */
const only = (kind, code, language) => readCode(code, language).tokens.filter(one => one[0] === kind).map(one => one[1])
/** Everything that has a kind, as `kind:text`. */
const all = (code, language) => readCode(code, language).tokens.filter(one => one[0]).map(([kind, text]) => `${kind}:${text}`)

test('Rust: a lifetime is no character, and a comment in a comment ends where it should', () => {
  assert.deepEqual(only('life', "fn f<'a, 'static_>(x: &'a str, y: &'_ u8) { 'outer: loop { break 'outer } }", 'rust'), ["'a", "'static_", "'a", "'_", "'outer", "'outer"])
  const chars = ["'a'", String.raw`'\''`, String.raw`'\\'`, String.raw`'\u{1F600}'`, String.raw`'\n'`, "b'x'", String.raw`b'\''`, "'字'", "' '"]
  assert.deepEqual(only('string', `let c = [${chars.join(', ')}];`, 'rust'), chars)
  assert.deepEqual(only('comment', 'a /* b /* c */ d */ e // f\ng /// h\n/* never closed', 'rust'), ['/* b /* c */ d */', '// f', '/// h', '/* never closed'])
})

test('Rust: raw and byte strings, attributes, macros, types and numbers', () => {
  const strings = [String.raw`r"a\"`, 'r#"b "c" "#', 'br##"d"# e"##', String.raw`b"\"f"`, 'c"g"', String.raw`"h\"i`]
  assert.deepEqual(only('string', strings.join(' '), 'rust'), strings)
  const numbers = ['1', '1_000u64', '0xFFu8', '0b1010_0001', '0o77', '1.5e-3f64', '2.0', '7usize']
  assert.deepEqual(only('number', numbers.join(' '), 'rust'), numbers)
  assert.deepEqual(only('number', '1..10', 'rust'), ['1', '10'])
  const macros = ['#[derive(Debug, Clone)]', '#![allow(dead_code)]', 'println!', 'vec!', '#[cfg(feature = "x]")]']
  assert.deepEqual(only('macro', `${macros[0]}\n${macros[1]}\nprintln!("a"); vec![1]; a != b; ${macros[4]} fn`, 'rust'), macros)
  assert.deepEqual(only('type', 'let a: Vec<Option<u32>> = Vec::new(); impl Trait for str {}', 'rust'), ['Vec', 'Option', 'u32', 'Vec', 'Trait', 'str'])
  assert.deepEqual(only('keyword', 'pub async fn name() -> impl Fn() { let mut x = self.y.await; }', 'rust').slice(0, 4), ['pub', 'async', 'fn', 'impl'])
  assert.ok(!only('keyword', 'let r#type = 1;', 'rust').includes('type'))
})

test('the other languages keep what is theirs', () => {
  const kinds = {
    'c++': [`auto s = R"x(a)" b)x"; int n = 1'000; // c`, ['string:R"x(a)" b)x"', "number:1'000", 'comment:// c']],
    py: ['@dec\ndef f(a): return f"{a}" # c\n"""doc\nmore"""', ['macro:@dec', 'keyword:def', 'string:f"{a}"', 'comment:# c', 'string:"""doc\nmore"""']],
    ts: ['const a = /[/"]x/g.test(b) / 2; let t = 1', ['string:/[/"]x/g', 'number:2', 'keyword:let']],
    sh: ['cargo build --release # c\necho "$HOME" x#y', ['call:cargo', 'comment:# c']],
    toml: ['[a.b]\nkey = "v" # c\nt = true', ['name:key', 'string:"v"', 'comment:# c']],
    json: ['{"a": [1, -2.5e3, true], "b": "c"}', ['name:"a"', 'number:-2.5e3', 'value:true', 'name:"b"', 'string:"c"']],
    yaml: ['a: b # c\n- d: "e: f"', ['name:a', 'comment:# c', 'name:d', 'string:"e: f"']],
    go: ['ch := make(chan int) // c\ns := `raw`', ['keyword:chan', 'type:int', 'string:`raw`']],
    java: ['@Override public int a() { return null; }', ['macro:@Override', 'keyword:public', 'type:int', 'value:null']],
    sql: ["select a from b where c = 'it''s' -- d", ['keyword:select', "string:'it''s'", 'comment:-- d']],
    html: ['<a href="x">b &amp; c</a><!-- d -->', ['name:href', 'string:"x"', 'value:&amp;', 'comment:<!-- d -->']],
    css: ['.a { color: #fff; width: calc(1px) } /* c */', ['name:color', 'number:#fff', 'call:calc', 'comment:/* c */']],
    diff: ['@@ -1 +1 @@\n-old\n+new\n same', ['macro:@@ -1 +1 @@', 'removed:-old', 'added:+new']],
    makefile: ['all: a.o\n\t$(CC) $@ # c', ['type:all', 'macro:$(CC)', 'macro:$@', 'comment:# c']],
    dockerfile: ['FROM a AS b\nRUN c', ['keyword:FROM', 'keyword:AS', 'keyword:RUN']],
    asm: ['main:\n  mov eax, 0x10 ; c', ['type:main', 'keyword:mov', 'name:eax', 'number:0x10', 'comment:; c']],
  }
  for (const [language, [code, wanted]] of Object.entries(kinds)) {
    const got = all(code, language)
    for (const one of wanted) assert.ok(got.includes(one), `${language}: ${one} in ${JSON.stringify(got)}`)
  }
})

test('an unknown language is plain text, and none is guessed only where that is safe', () => {
  assert.deepEqual(readCode('let x = 1', 'brainfog'), { label: 'brainfog', tokens: [['', 'let x = 1']] })
  assert.deepEqual(readCode('let x = 1'), { label: 'Text', tokens: [['', 'let x = 1']] })
  assert.equal(readCode('for (;;) {}', 'text').label, 'Text')
  assert.deepEqual(['{"a": 1}', '{a: 1}', 'diff --git a/x b/x\n'].map(code => readCode(code).label), ['JSON', 'Text', 'Diff'])
  for (const info of ['rust,ignore', 'Rust', 'rs title="a"']) assert.equal(readCode('', info).label, 'Rust')
  for (const name of ['constructor', '__proto__', 'toString', '<b>']) assert.equal(readCode('a', name).label, name)
})

test('nothing of the code is lost, wherever it is cut off, and all of it stays text', () => {
  const doc = documentOf()
  const code = String.raw`/* a /* b */ */ #[x] fn f<'a>(s: &'a str) { r#"<img src=x onerror=alert(1)>"#; '\''; "</script>"; 1.0e }` + '\n`${`<b>`}`\n<script>alert(1)</script>\n'
  for (const language of ['rust', 'c', 'python', 'js', 'shell', 'toml', 'json', 'yaml', 'go', 'java', 'sql', 'html', 'css', 'diff', 'make', 'docker', 'asm', '']) {
    for (let i = 0; i <= code.length; i++) {
      assert.equal(readCode(code.slice(0, i), language).tokens.map(one => one[1]).join(''), code.slice(0, i), language)
    }
    const el = doc.createElement('code')
    el.append(...tokenNodes(readCode(code, language).tokens, doc))
    assert.ok(!/<(?!\/?(?:code|span)\b)/.test(htmlOf(el)), htmlOf(el))
    assert.ok(el.all('span').every(one => /^is-[a-z]+$/.test(one.className) && one.kids.every(kid => kid.nodeType === 3)))
  }
})

test('odd code of 100 KB takes no time to speak of', () => {
  const odd = ['a', ' ', '\n', '"', "'", '`', '/*', '/[', '#[', '${', '`${', '<a b="', '<!', '{', '-', '- a', 'a: ', "'a", 'r#', 'R"(', '\\', 'a=', '1e+', '@a', '%', '--a', "f'''"]
  let worst = [0]
  for (const language of ['rust', 'cpp', 'python', 'ts', 'shell', 'toml', 'json', 'yaml', 'go', 'java', 'sql', 'html', 'css', 'diff', 'make', 'docker', 'asm']) {
    for (const piece of odd) {
      const code = piece.repeat(Math.ceil(100_000 / piece.length))
      const from = performance.now()
      readCode(code, language)
      const ms = performance.now() - from
      if (ms > worst[0]) worst = [ms, language, piece]
    }
  }
  // Tens of milliseconds at the worst. What goes over the code again and again takes seconds.
  assert.ok(worst[0] < 1000, worst.join(' '))
})
