// Highlights code: one lexer, and for each language a list of rules. The page gets
// this file pasted into its script.
//
// A rule looks at one place in the code and gives undefined, or the pieces it found
// there as [kind, end] pairs. Once a rule has begun a comment or a string it takes
// it to its end, or to the end of the code: so no stretch is gone over twice, and
// code that is still being written keeps its colours.

const set = words => new Set(words.split(' '))
const NONE = new Set()

const match = (kind, pattern) => (code, at) => {
  pattern.lastIndex = at
  const end = pattern.test(code) ? pattern.lastIndex : at
  return end > at ? [[kind, end]] : undefined
}
/** A rule for the first thing in a line, or for what follows a mark such as a list's dash. */
const atHead = rule => (code, at, now) => (now.isHead ? rule(code, at, now) : undefined)
const after = (marks, rule) => (code, at, now) => (marks.includes(now.before) ? rule(code, at, now) : undefined)

const endOf = (code, mark, from) => {
  const at = code.indexOf(mark, from)
  return at < 0 ? code.length : at + mark.length
}
const lineEnd = (code, from) => {
  const at = code.indexOf('\n', from)
  return at < 0 ? code.length : at
}

/** With `isApart` the mark counts only after a space, as `#` does in a shell. */
const lineComment = (mark, isApart = false) => (code, at) =>
  code.startsWith(mark, at) && !(isApart && /\S/.test(code[at - 1] ?? ' ')) ? [['comment', lineEnd(code, at)]] : undefined

const blockComment = (open, close, isNested = false) => (code, at) => {
  if (!code.startsWith(open, at)) return undefined
  if (!isNested) return [['comment', endOf(code, close, at + open.length)]]
  let i = at + open.length
  for (let depth = 1; depth && i < code.length;) {
    if (code.startsWith(close, i)) [depth, i] = [depth - 1, i + close.length]
    else if (code.startsWith(open, i)) [depth, i] = [depth + 1, i + open.length]
    else i++
  }
  return [['comment', i]]
}

function quoteEnd(code, from, close, isLong, escape) {
  for (let i = from; i < code.length; i++) {
    if (code[i] === escape) i++
    else if (code.startsWith(close, i)) return i + close.length
    else if (!isLong && code[i] === '\n') return i
  }
  return code.length
}
/** `isLong` lets it go on over the end of the line. */
const quoted = (open, { close = open, isLong = false, escape = '\\', kind = 'string' } = {}) => (code, at) =>
  code.startsWith(open, at) ? [[kind, quoteEnd(code, at + open.length, close, isLong, escape)]] : undefined

/** A string whose end depends on how it begins: `open` matches the beginning, and `close` makes the end of it. */
const raw = (open, close) => (code, at) => {
  open.lastIndex = at
  const hit = open.exec(code)
  return hit ? [['string', endOf(code, close(hit), open.lastIndex)]] : undefined
}

const NAME = /[\p{L}_][\p{L}\p{N}_]*/uy
const DOLLAR_NAME = /[\p{L}_$][\p{L}\p{N}_$]*/uy
const number = match('number', /\d\w*(?:\.(?=\d)\w+)?(?:(?<=[eEpP])[+-]\d\w*)?/y)

const word = ({ keyword = NONE, type = NONE, value = NONE, pattern = NAME, isTitled = true, isCaseless = false, members = NONE } = {}) => (code, at) => {
  pattern.lastIndex = at
  if (!pattern.test(code)) return undefined
  const end = pattern.lastIndex
  const text = code.slice(at, end)
  const name = isCaseless ? text.toLowerCase() : text
  const isMember = code[at - 1] === '.' && code[at - 2] !== '.'
  const kindOf = () => {
    if (!isMember || members.has(name)) {
      if (keyword.has(name)) return 'keyword'
      if (value.has(name)) return 'value'
      if (type.has(name)) return 'type'
    }
    if (isTitled && end - at < 200) {
      if (/^\p{Lu}[\p{Lu}\p{N}_]+$/u.test(text)) return 'value'
      if (/^\p{Lu}/u.test(text)) return 'type'
    }
    return code[end] === '(' ? 'call' : ''
  }
  return [[kindOf(), end]]
}

const slashes = lineComment('//')
const stars = blockComment('/*', '*/')
const hash = lineComment('#', true)
const double = quoted('"')
const single = quoted("'")
const at = match('macro', /@[\p{L}_][\p{L}\p{N}_.]*/uy)

/** An attribute such as #[cfg(test)], with the brackets in it. */
function attribute(code, from) {
  const open = code.startsWith('#[', from) ? 2 : code.startsWith('#![', from) ? 3 : 0
  if (!open) return undefined
  let i = from + open
  for (let depth = 1; depth && i < code.length;) {
    if (code[i] === '"') i = quoteEnd(code, i + 1, '"', true, '\\')
    else depth += { '[': 1, ']': -1 }[code[i++]] ?? 0
  }
  return [['macro', i]]
}

const rust = [
  slashes, blockComment('/*', '*/', true), attribute,
  raw(/(?:br|cr|r)(#*)"/y, ([, hashes]) => `"${hashes}`),
  quoted('b"', { close: '"', isLong: true }), quoted('c"', { close: '"', isLong: true }), quoted('"', { isLong: true }),
  // A quote is a character when another closes it at once, and else a lifetime or a label.
  match('string', /b?'(?:\\(?:x[\da-fA-F]{2}|u\{[\da-fA-F_]{1,8}\}|[^])|[^\\'\n])'/uy),
  match('life', /'[\p{L}_][\p{L}\p{N}_]*/uy),
  match('', /r#[\p{L}_][\p{L}\p{N}_]*/uy),
  match('macro', /[\p{L}_][\p{L}\p{N}_]*!(?!=)|\$[\p{L}_][\p{L}\p{N}_]*/uy),
  number,
  word({
    keyword: set('as async await break const continue crate dyn else enum extern fn for gen if impl in let loop match mod move mut pub ref return self static struct super trait type union unsafe use where while yield'),
    type: set('bool char f16 f32 f64 f128 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize Self'),
    value: set('true false'),
    members: set('await'),
  }),
]

const cWords = 'alignas alignof auto break case const constexpr continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef typeof union volatile while _Atomic _Generic _Noreturn _Static_assert static_assert thread_local'
const cTypes = 'bool char double float int long short signed unsigned void size_t ssize_t ptrdiff_t intptr_t uintptr_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t'
const cLike = (keyword, type) => [
  slashes, stars,
  atHead(match('macro', /#[ \t]*\w+/y)),
  after(['#include'], match('string', /<[^>\n]*>/y)),
  raw(/(?:u8|[uUL])?R"([^()\\\s]{0,16})\(/y, ([, mark]) => `)${mark}"`),
  match('string', /(?:u8|[uUL])(?=["'])/y), double, single,
  match('macro', /\[\[[\w:, ]+\]\]/y),
  match('number', /\d\w*(?:'\w+)*(?:\.(?=\d)\w+)?(?:(?<=[eEpP])[+-]\d\w*)?/y),
  word({ keyword: set(keyword), type: set(type), value: set('true false NULL nullptr') }),
]
const c = cLike(cWords, cTypes)
const cpp = cLike(
  `${cWords} and catch class co_await co_return co_yield concept const_cast consteval constinit decltype delete dynamic_cast explicit export final friend module mutable namespace new noexcept not operator or override private protected public reinterpret_cast requires static_cast template this throw try typeid typename using virtual`,
  `${cTypes} char8_t char16_t char32_t wchar_t`,
)

const PREFIX = '(?:[rRbBuUfFtT]|[rR][bBfFtT]|[bBfFtT][rR])?'
const python = [
  hash,
  raw(new RegExp(`${PREFIX}("""|''')`, 'y'), ([, mark]) => mark),
  match('string', new RegExp(`${PREFIX}(?=["'])`, 'y')), double, single,
  atHead(at), number,
  word({
    keyword: set('and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try type while with yield'),
    type: set('bool bytes complex dict float frozenset int list object set str tuple'),
    value: set('True False None self cls'),
  }),
]

/** A template literal: what is in ${…} is code again, with templates of its own. */
function template(code, from) {
  if (code[from] !== '`') return undefined
  const pieces = []
  const open = ['`']
  let i = from + 1
  const turn = (kind, end) => { pieces.push([kind, end]) }
  while (i < code.length && open.length) {
    const char = code[i]
    if (open.at(-1) === '`') {
      if (char === '\\') i++
      else if (char === '`') open.pop()
      else if (char === '$' && code[i + 1] === '{') {
        turn('string', i++)
        open.push('{')
      }
    } else if (char === '"' || char === "'") i = quoteEnd(code, i + 1, char, false, '\\') - 1
    else if (char === '{') open.push('{')
    else if (char === '`') {
      turn('', i)
      open.push('`')
    } else if (char === '}') {
      open.pop()
      if (open.at(-1) === '`') turn('', i + 1)
    }
    i++
  }
  return [...pieces, [open.at(-1) === '{' ? '' : 'string', Math.min(i, code.length)]]
}

// A slash begins a pattern where a value can stand, and divides after one. Looked at
// only so far, as one that is never closed is no pattern.
function pattern(code, from, { before, kind }) {
  if (code[from] !== '/' || /^(?:number|string|value|type)$/.test(kind)) return undefined
  if (kind !== 'keyword' && /[\p{L}\p{N}_$)\]}]$/u.test(before)) return undefined
  let isInClass = false
  for (let i = from + 1; i < Math.min(code.length, from + 400) && code[i] !== '\n'; i++) {
    if (code[i] === '\\') i++
    else if (code[i] === '[') isInClass = true
    else if (code[i] === ']') isInClass = false
    else if (code[i] === '/' && !isInClass) {
      while (/[a-z]/.test(code[i + 1] ?? '')) i++
      return [['string', i + 1]]
    }
  }
  return undefined
}
const jsWords = 'as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof using var void while with yield'
const jsLike = (keyword, type) => [
  slashes, stars, pattern, template, double, single, at, number,
  word({ pattern: DOLLAR_NAME, keyword: set(keyword), type: set(type), value: set('true false null undefined NaN Infinity') }),
]
const js = jsLike(jsWords, 'Array Map Set Promise Object')
const ts = jsLike(
  `${jsWords} abstract asserts declare enum implements infer interface is keyof namespace private protected public readonly satisfies type`,
  'any bigint boolean never number object string symbol unknown',
)

const variable = match('macro', /\$(?:\{[^}\n]*\}?|[\p{L}_][\p{L}\p{N}_]*|[@*#?$!\d<^+-])/uy)
const COMMAND = ['', '$ ', '% ', '|', '||', '&&', ';', '(', '`', '{', '!', 'then', 'do', 'else', 'sudo', 'exec', 'time']
const shellWords = set('if then else elif fi for while until do done case esac in function select return export local readonly declare unset exit source')
const shell = [
  hash, atHead(match('comment', /[$%] (?=\S)/y)),
  quoted("'", { isLong: true, escape: '' }), quoted('"', { isLong: true }), variable,
  match('name', /[A-Za-z_]\w*(?==)/y),
  (code, at, { before }) => {
    const [[kind, end]] = word({ pattern: /[\p{L}_][\p{L}\p{N}_.+-]*/uy, keyword: shellWords, isTitled: false })(code, at) ?? [['', at]]
    if (end === at) return undefined
    return [[kind === 'keyword' ? kind : COMMAND.includes(before) ? 'call' : '', end]]
  },
  match('', /[-/~.][\p{L}\p{N}_./~+-]*/uy),
  number,
]

const toml = [
  hash, atHead(match('type', /\[\[?[^\]\n]*\]{0,2}/y)),
  (code, at, now) => (now.isHead || '{,'.includes(now.before) ? match('name', /[\w-]+(?:\.[\w-]+)*(?=[ \t]*=)/y)(code, at) : undefined),
  raw(/("""|''')/y, ([, mark]) => mark), double, quoted("'", { escape: '' }),
  match('number', /[+-]?\d[\w:.+-]*/y),
  word({ value: set('true false inf nan'), isTitled: false }),
]

const json = [
  slashes, stars,
  (code, at) => {
    const [[, end]] = double(code, at) ?? [['', at]]
    if (end === at) return undefined
    let next = end
    while (/\s/.test(code[next] ?? '')) next++
    return [[code[next] === ':' ? 'name' : 'string', end]]
  },
  match('number', /-?\d[\w.+-]*/y), word({ value: set('true false null'), isTitled: false }),
]

const yaml = [
  hash, atHead(match('macro', /---|\.\.\.|%.*/y)),
  atHead(match('name', /(?:"[^"\n]*"|'[^'\n]*'|[^\s#:'"{}[\],&*!|>%@`-][^#:\n]*)(?=:(?:\s|$))/y)),
  double, quoted("'", { escape: '' }),
  match('macro', /[&*][\w-]+|![\w!/.:-]*/y),
  match('number', /-?\d[\w:.+-]*(?=\s|$|[,\]}])/y),
  word({ value: set('true false null yes no on off'), pattern: /[\p{L}_][\p{L}\p{N}_./-]*/uy, isTitled: false }),
]

const go = [
  slashes, stars, quoted('`', { isLong: true, escape: '' }), double, single, number,
  word({
    keyword: set('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'),
    type: set('any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr'),
    value: set('true false nil iota'),
  }),
]

const java = [
  slashes, stars, raw(/"""/y, () => '"""'), double, single, at, number,
  word({
    pattern: DOLLAR_NAME,
    keyword: set('abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new non-sealed package permits private protected public record return sealed static strictfp super switch synchronized this throw throws transient try var volatile while yield'),
    type: set('boolean byte char double float int long short void'),
    value: set('true false null'),
  }),
]

const sql = [
  lineComment('--'), stars, quoted("'", { isLong: true, escape: '' }), quoted('"', { escape: '', kind: 'name' }), quoted('`', { escape: '', kind: 'name' }),
  number,
  word({
    isCaseless: true, isTitled: false,
    keyword: set('add all alter analyze and as asc begin between by cascade case check collate column commit constraint create cross database default delete desc distinct drop else end except exists explain foreign from full grant group having if in index inner insert intersect into is join key left like limit natural not offset on or order outer over partition primary references returning revoke right rollback row rows select set table temporary then to transaction trigger union unique update using vacuum values view when where window with'),
    type: set('bigint blob boolean bytea char date decimal double float int integer interval json jsonb numeric real serial smallint text time timestamp timestamptz uuid varchar'),
    value: set('true false null'),
  }),
]

/** A tag with its attributes, up to the `>`. What a script or a style holds follows as such. */
function tag(code, from) {
  const [open, name] = /^<\/?([A-Za-z][\w:.-]{0,60})/.exec(code.slice(from, from + 64)) ?? []
  if (!open) return undefined
  const pieces = [['keyword', from + open.length]]
  let i = from + open.length
  while (i < code.length && code[i] !== '>') {
    const start = i
    if (code[i] === '"' || code[i] === "'") {
      i = quoteEnd(code, i + 1, code[i], true, '')
      pieces.push(['string', i])
    } else if (/[^\s=/<]/.test(code[i])) {
      while (i < code.length && /[^\s=/>"'<]/.test(code[i])) i++
      pieces.push([code[start - 1] === '=' ? 'string' : 'name', i])
    } else pieces.push(['', ++i])
  }
  if (i < code.length) pieces.push(['keyword', ++i])
  const inner = open[1] !== '/' && { script: js, style: css }[name.toLowerCase()]
  if (!inner) return pieces
  const close = code.indexOf(`</${name}`, i)
  const inside = code.slice(i, close < 0 ? code.length : close)
  for (const [kind, text] of lex(inside, inner)) pieces.push([kind, i += text.length])
  return pieces
}
const css = [
  stars, double, single, match('keyword', /@[\w-]+|!important\b/y),
  match('name', /--[\w-]+/y),
  (code, at, { depth, before }) => (depth && ['', '{', ';', '}'].includes(before) ? match('name', /[\w-]+(?=\s?:\s)/y)(code, at) : undefined),
  (code, at, { depth }) => (depth ? match('number', /#[\da-fA-F]{3,8}\b/y) : match('type', /[.#][\w-]+/y))(code, at),
  match('number', /-?\d[\w.]*%?/y),
  word({ pattern: /[\p{L}_-][\w-]*/uy, isTitled: false }),
]
const html = [
  blockComment('<!--', '-->'), match('macro', /<[!?][^>]*>?/y), tag,
  match('value', /&#?\w{1,12};/y),
  match('', /[^<&]+/y),
]

const diff = [
  match('macro', /(?:diff |index |@@|\+\+\+ |--- ).*/y),
  match('added', /\+.*/y), match('removed', /-.*/y), match('comment', /\\ .*/y), match('', /.+/y),
]
const isFirstColumn = rule => (code, at, now) => (at === 0 || code[at - 1] === '\n' ? rule(code, at, now) : undefined)

const makefile = [
  hash,
  isFirstColumn(match('keyword', /-?(?:include|ifeq|ifneq|ifdef|ifndef|else|endif|define|endef|export|override|vpath)\b/y)),
  isFirstColumn(match('name', /[\w.-]+(?=[ \t]*(?::{1,3}|[+?!])?=)/y)),
  isFirstColumn(match('type', /[^\s:#=][^:#=\n]*(?=:)/y)),
  match('macro', /\$(?:\([^()\n]*\)?|\{[^}\n]*\}?|[@<^+?*%$])/y),
  double, single, number, match('', /[\p{L}_][\p{L}\p{N}_./-]*/uy),
]

const dockerfile = [
  atHead(lineComment('#')),
  atHead(match('keyword', /(?:ADD|ARG|CMD|COPY|ENTRYPOINT|ENV|EXPOSE|FROM|HEALTHCHECK|LABEL|MAINTAINER|ONBUILD|RUN|SHELL|STOPSIGNAL|USER|VOLUME|WORKDIR)\b/iy)),
  match('keyword', /AS\b/y), double, single, variable,
  match('name', /--[\w-]{1,40}(?==)|[A-Za-z_]\w*(?==)/y), number, match('', /[\p{L}_][\p{L}\p{N}_./:-]*/uy),
]

const assembly = [
  lineComment(';'), slashes, stars,
  match('number', /#-?\d\w*|\$-?\d\w*/y), hash,
  double, single,
  atHead(match('type', /[\w.$@]+(?=:)/y)),
  atHead(match('macro', /\.\w+/y)), atHead(match('keyword', /[A-Za-z_][\w.]*/y)),
  match('name', /%\w+|(?:[re]?(?:[abcd]x|[sd]i|[sb]p|ip)|[abcd][hl]|r\d{1,2}[bdw]?|[xwvqs]\d{1,2}|[xyz]mm\d{1,2}|sp|lr|pc|fp|zero|ra|[ast]\d{1,2})\b/y),
  number, match('', /[\p{L}_.][\p{L}\p{N}_.$@]*/uy),
]

const LANGUAGES = [
  ['Rust', 'rust rs', rust],
  ['C', 'c h', c],
  ['C++', 'cpp c++ cc cxx hpp hh cuda', cpp],
  ['Python', 'python py python3 pycon', python],
  ['JavaScript', 'javascript js jsx mjs cjs node', js],
  ['TypeScript', 'typescript ts tsx mts', ts],
  ['Shell', 'shell sh bash zsh console shellsession shell-session', shell],
  ['TOML', 'toml', toml],
  ['JSON', 'json jsonc json5 jsonl', json],
  ['YAML', 'yaml yml', yaml],
  ['Go', 'go golang', go],
  ['Java', 'java', java],
  ['SQL', 'sql postgres postgresql sqlite mysql', sql],
  ['HTML', 'html xml svg xhtml vue', html],
  ['CSS', 'css scss less', css],
  ['Diff', 'diff patch', diff],
  ['Makefile', 'makefile make mk', makefile],
  ['Dockerfile', 'dockerfile docker containerfile', dockerfile],
  ['Assembly', 'asm assembly nasm x86asm armasm gas s', assembly],
]
const byName = new Map(LANGUAGES.flatMap(([label, names, rules]) => names.split(' ').map(name => [name, { label, rules }])))

/** Code as [kind, text] pairs, which put together are the code. A kind may be ''. */
function lex(code, rules) {
  const out = []
  const put = (kind, text) => {
    const last = out.at(-1)
    if (last?.[0] === kind) last[1] += text
    else out.push([kind, text])
  }
  // What came before in the line, for the rules that ask.
  const now = { isHead: true, before: '', kind: '', depth: 0 }
  let i = 0
  while (i < code.length) {
    const char = code[i]
    if (/\s/.test(char)) {
      if (char === '\n') [now.isHead, now.before, now.kind] = [true, '', '']
      put('', char)
      i++
      continue
    }
    let hit
    for (const rule of rules) if ((hit = rule(code, i, now))) break
    const from = i
    if (hit) {
      for (const [kind, end] of hit) {
        if (end > i) put(kind, code.slice(i, end))
        i = end
      }
    } else {
      const text = String.fromCodePoint(code.codePointAt(i))
      put('', text)
      i += text.length
    }
    const text = i - from > 40 ? code.slice(i - 40, i) : code.slice(from, i)
    if (text === '{') now.depth++
    else if (text === '}') now.depth = Math.max(0, now.depth - 1)
    // Two marks in a row, as in `||`, count as one.
    now.before = !hit && /^[|&]$/.test(text) && code[from - 1] === text ? text + text : text
    now.kind = hit?.at(-1)[0] ?? ''
    // A list's dash leaves what follows it at the head.
    if (!(text === '-' && /\s/.test(code[i] ?? ' '))) now.isHead = false
  }
  return out
}

/** A guess only where a wrong one is next to impossible. */
function guess(code) {
  if (/^(?:diff --git |--- \S.*\n\+\+\+ |@@ -\d)/.test(code)) return byName.get('diff')
  if (/^#!.{0,40}\b(?:ba|z|da)?sh\b/.test(code)) return byName.get('shell')
  if (/^#!.{0,40}\bpython/.test(code)) return byName.get('python')
  if (/^\s*[[{]/.test(code) && code.length < 50_000) {
    try {
      JSON.parse(code)
      return byName.get('json')
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * Code in the language a fence names: { label, tokens }, the tokens as [kind, text].
 * What isn't known is one plain token.
 */
export function readCode(code, info = '') {
  const name = /^[^\s,{:]*/.exec(info.trim())[0].replace(/^\./, '')
  const known = name ? byName.get(name.toLowerCase()) : guess(code)
  if (known) return { label: known.label, tokens: lex(code, known.rules) }
  const isText = !name || /^(?:text|txt|plain|plaintext|none)$/i.test(name)
  return { label: isText ? 'Text' : name.slice(0, 24), tokens: code ? [['', code]] : [] }
}

/** The tokens as nodes for a `code` element: text, and spans with a class for the kind. */
export const tokenNodes = (tokens, doc) =>
  tokens.map(([kind, text]) => {
    if (!kind) return text
    const el = doc.createElement('span')
    el.className = `is-${kind}`
    el.append(text)
    return el
  })
