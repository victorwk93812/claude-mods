// A stand-in for a browser's document, with as much of it as the page uses. What it
// builds can be looked at: `kids`, `attrs`, `on` (what hears an event) and `all(tag)`.

class Piece {
  parentNode = null
  constructor(doc) { this.ownerDocument = doc }
  get at() { return this.parentNode.childNodes.indexOf(this) }
  get nextSibling() { return this.parentNode?.childNodes[this.at + 1] ?? null }
  get previousSibling() { return this.parentNode?.childNodes[this.at - 1] ?? null }
  get isConnected() { return this.ownerDocument.root === this || !!this.parentNode?.isConnected }
  remove() {
    if (!this.parentNode) return
    this.parentNode.childNodes.splice(this.at, 1)
    this.parentNode = null
  }
  put(offset, more) {
    const { parentNode } = this
    const { nextSibling } = this
    for (const one of more) parentNode.insertBefore(this.ownerDocument.nodeOf(one), offset ? nextSibling : this)
  }
  before(...more) { this.put(0, more) }
  after(...more) { this.put(1, more) }
  replaceWith(...more) {
    this.before(...more)
    this.remove()
  }
}

class Text extends Piece {
  nodeType = 3
  nodeName = '#text'
  constructor(doc, data) {
    super(doc)
    this.data = String(data)
  }
  get textContent() { return this.data }
  appendData(more) { this.data += more }
}

const dashed = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)

class Element extends Piece {
  nodeType = 1
  childNodes = []
  on = {}
  attrs = {}
  value = ''
  // Sizes that are never worked out here. A check sets what it needs.
  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0
  clientWidth = 0
  hidden = false
  disabled = false
  style = { setProperty: (name, value) => { this.style[name] = value }, removeProperty: name => { delete this.style[name] } }
  dataset = new Proxy({}, {
    get: (_, name) => this.attrs[`data-${dashed(name)}`],
    set: (_, name, value) => { this.attrs[`data-${dashed(name)}`] = String(value); return true },
  })
  constructor(doc, tag, isDrawing = false) {
    super(doc)
    this.tag = tag
    this.nodeName = isDrawing ? tag : tag.toUpperCase()
    this.tagName = this.nodeName
  }
  get kids() { return this.childNodes }
  get firstChild() { return this.childNodes[0] ?? null }
  get lastChild() { return this.childNodes.at(-1) ?? null }
  get lastElementChild() { return this.childNodes.findLast(one => one.nodeType === 1) ?? null }
  get id() { return this.attrs.id ?? '' }
  set id(value) { this.attrs.id = String(value) }
  get className() { return this.attrs.class ?? '' }
  set className(value) { this.attrs.class = String(value) }
  get classList() {
    const has = name => this.className.split(' ').includes(name)
    const toggle = (name, isOn = !has(name)) => { this.className = [...this.className.split(' ').filter(one => one && one !== name), ...(isOn ? [name] : [])].join(' ') }
    return { contains: has, toggle, add: name => toggle(name, true), remove: name => toggle(name, false) }
  }
  get textContent() { return this.childNodes.map(one => one.textContent).join('') }
  set textContent(text) { this.replaceChildren(...(text ? [text] : [])) }
  setAttribute(name, value) { this.attrs[name] = String(value) }
  getAttribute(name) { return this.attrs[name] ?? null }
  removeAttribute(name) { delete this.attrs[name] }
  insertBefore(one, next) {
    one.remove()
    this.childNodes.splice(next ? next.at : this.childNodes.length, 0, one)
    one.parentNode = this
    return one
  }
  append(...more) { for (const one of more) this.insertBefore(this.ownerDocument.nodeOf(one), null) }
  prepend(...more) {
    const { firstChild } = this
    for (const one of more) this.insertBefore(this.ownerDocument.nodeOf(one), firstChild)
  }
  replaceChildren(...more) {
    for (const one of [...this.childNodes]) one.remove()
    this.append(...more)
  }
  contains(one) {
    for (let at = one; at; at = at.parentNode) if (at === this) return true
    return false
  }
  all(tag) { return this.childNodes.flatMap(one => (one.nodeType === 1 ? [...(one.tag === tag ? [one] : []), ...one.all(tag)] : [])) }
  /** `tag.class[name=value]`, or several of them with commas. What needs a layout is never so. */
  matches(wanted) {
    return wanted.split(',').some(one => {
      const [, tag, classes, name, value] = /^\s*([a-z]*)((?:\.[\w-]+)*)(?:\[([\w-]+)=([\w-]+)\])?\s*$/.exec(one) ?? []
      return tag !== undefined && !!(tag || classes || name) && (!tag || tag === this.tag) &&
        classes.split('.').every(each => !each || this.classList.contains(each)) && (!name || this.attrs[name] === value)
    })
  }
  closest(wanted) {
    for (let at = this; at; at = at.parentNode) if (at.matches(wanted)) return at
    return null
  }
  querySelectorAll(wanted) { return this.childNodes.flatMap(one => (one.nodeType === 1 ? [...(one.matches(wanted) ? [one] : []), ...one.querySelectorAll(wanted)] : [])) }
  querySelector(wanted) { return this.querySelectorAll(wanted)[0] ?? null }
  addEventListener(name, hear) {
    const before = this.on[name]
    this.on[name] = before ? e => { before(e); hear(e) } : hear
  }
  focus() { this.ownerDocument.activeElement = this }
  blur() { this.ownerDocument.activeElement = null }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } }
  setPointerCapture() {}
  hasPointerCapture() { return true }
  scrollIntoView() {}
  showModal() { this.open = true }
  close() { this.open = false }
  requestSubmit() { this.on.submit({ preventDefault() {} }) }
}

function named(el, id) {
  for (const one of el.childNodes) {
    const found = one.nodeType === 1 && (one.id === id ? one : named(one, id))
    if (found) return found
  }
  return null
}

const VOID = new Set(['meta', 'link', 'input', 'br', 'hr'])
const decode = text => text.replace(/&(amp|lt|gt|quot);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[name])

/** A document, with what the markup says in it. Scripts and styles are passed over. */
export function documentOf(markup = '') {
  const doc = {
    title: '', activeElement: null, hidden: false,
    nodeOf: one => (typeof one === 'object' ? one : new Text(doc, one)),
    createElement: tag => new Element(doc, tag),
    createElementNS: (_, tag) => new Element(doc, tag, true),
    createTextNode: text => new Text(doc, text),
    getElementById: id => named(doc.root, id),
    querySelector: wanted => doc.root.querySelector(wanted),
    querySelectorAll: wanted => doc.root.querySelectorAll(wanted),
  }
  doc.root = doc.documentElement = new Element(doc, 'html')
  doc.body = new Element(doc, 'body')
  let at = doc.root
  const plain = markup.replace(/<(script|style)\b[\s\S]*?<\/\1>|<!doctype[^>]*>|<\/?html[^>]*>/gi, '')
  for (const [, end, tag, inside, isClosed, text] of plain.matchAll(/<(\/?)([\w-]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    if (text !== undefined) {
      if (text.trim()) at.append(decode(text))
      continue
    }
    if (end) {
      if (at.tag !== tag) throw new Error(`</${tag}> where <${at.tag}> is open`)
      at = at.parentNode
      continue
    }
    const el = new Element(doc, tag)
    for (const [, name, value = ''] of inside.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      el.setAttribute(name, decode(value))
      if (name === 'hidden' || name === 'disabled') el[name] = true
    }
    at.append(el)
    if (!isClosed && !VOID.has(tag)) at = el
  }
  if (at !== doc.root) throw new Error(`<${at.tag}> is never closed`)
  // The page has no <body> tag of its own: all of it is in one, as a browser has it.
  doc.body.append(...doc.root.childNodes.filter(one => !['meta', 'link', 'title'].includes(one.tag)))
  doc.root.append(doc.body)
  return doc
}

const escape = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
/** What was built, as markup. Of the attributes, those that lead somewhere, and with `isFull` the classes too. */
export function htmlOf(node, isFull = false) {
  if (typeof node === 'string') return escape(node)
  if (node.nodeType === 3) return escape(node.data)
  const says = [...(isFull && node.className ? [['class', node.className]] : []), ...(node.href ? [['href', node.href]] : []), ...(node.type === 'checkbox' ? [['checked', String(node.checked)]] : [])]
  return `<${node.tag}${says.map(([name, value]) => ` ${name}="${escape(value)}"`).join('')}>${node.childNodes.map(one => htmlOf(one, isFull)).join('')}</${node.tag}>`
}
