// What the other parts of the page share.
const SVG = 'http://www.w3.org/2000/svg'
const $ = id => document.getElementById(id)

// The project shown, '' for the list, and the session that answers for it, '' when
// it is offline. What is asked names both, and no other session takes it. `can` is
// what that session does besides answering.
let place = '', run = '', can = []
// The concepts of the project shown, by id: { data } and what the map adds.
let nodes = new Map()

const element = (tag, name, text) => {
  const el = document.createElement(tag)
  if (name) el.className = name
  if (text) el.textContent = text
  return el
}
const button = (name, text, press) => {
  const el = element('button', name, text)
  el.type = 'button'
  if (press) el.addEventListener('click', press)
  return el
}
const drawing = (tag, parent, name) => {
  const el = document.createElementNS(SVG, tag)
  if (name) el.setAttribute('class', name)
  parent.append(el)
  return el
}
const sign = name => {
  const svg = document.createElementNS(SVG, 'svg')
  drawing('use', svg).setAttribute('href', `#s-${name}`)
  return svg
}
const setText = (el, text) => {
  if (el.textContent !== text) el.textContent = text
}
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

const asks = query => matchMedia(query).matches
const isNarrow = () => asks('(max-width: 760px)')
const isTouch = () => asks('(hover: none) and (pointer: coarse)')
/** Whether to leave out motion: the person asks for that, or nobody is looking. */
const isStill = () => document.hidden || asks('(prefers-reduced-motion: reduce)')

// What is kept: in this browser, or with `sessionStorage` until the tab closes.
const PREFIX = 'concepts-'
const storage = kind => {
  try { return kind === 'tab' ? sessionStorage : localStorage } catch { return undefined }
}
const kept = (name, kind) => {
  try { return storage(kind).getItem(PREFIX + name) ?? '' } catch { return '' }
}
function keep(name, value, kind) {
  try { value ? storage(kind).setItem(PREFIX + name, value) : storage(kind).removeItem(PREFIX + name) } catch {}
}
const keptObject = name => {
  try { return Object(JSON.parse(kept(name) || '{}')) } catch { return {} }
}
/** Forgets what was kept of the projects, on signing out. */
function forgetAll() {
  for (const [kind, names] of [['browser', /^concepts-(?:places|folded)-/], ['tab', /^concepts-draft-/]]) {
    try {
      const held = storage(kind)
      const all = Array.from({ length: held.length }, (_, i) => held.key(i))
      for (const name of all) if (names.test(name)) held.removeItem(name)
    } catch {}
  }
}

/** Runs `work` with 0 to 1 over a short while, and gives what ends it early. */
function glide(work, ms = 240) {
  if (isStill()) {
    work(1)
    return () => undefined
  }
  let from = 0
  let isOver = false
  const step = now => {
    if (isOver) return
    from ||= now
    const t = Math.min(1, (now - from) / ms)
    work(1 - (1 - t) ** 3)
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
  return () => { isOver = true }
}

async function copyText(text, button) {
  const was = button.textContent
  let isDone = true
  try { await navigator.clipboard.writeText(text) } catch { isDone = false }
  if (button.isTold) return
  button.isTold = true
  button.textContent = isDone ? 'Copied' : "Couldn't copy"
  setTimeout(() => {
    button.isTold = false
    button.textContent = was
  }, 1600)
}

// System, light or dark, as it is chosen here.
const THEMES = ['', 'light', 'dark']
function setTheme(theme) {
  document.documentElement.dataset.theme = theme
  keep('theme', theme)
  const name = theme || 'system'
  for (const el of document.querySelectorAll('.theme')) {
    el.replaceChildren(sign(name))
    el.title = `Theme: ${name}`
    el.setAttribute('aria-label', `Theme: ${name}. Change it`)
  }
  tint()
}
/** Gives a phone's own bars the page's colour. */
function tint() {
  const color = getComputedStyle(document.body).backgroundColor
  if (color) document.querySelector('meta[name=theme-color]').content = color
}
for (const el of document.querySelectorAll('.theme')) {
  el.addEventListener('click', () => setTheme(THEMES[(THEMES.indexOf(document.documentElement.dataset.theme) + 1) % 3]))
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', tint)
setTheme(THEMES.includes(kept('theme')) ? kept('theme') : '')

// A line at the foot of the page, and one that stays for a while.
let notice = '', noticeUntil = 0
function say(text, isLasting = false) {
  if (isLasting) [notice, noticeUntil] = [text, Date.now() + 10_000]
  setText($('said'), Date.now() < noticeUntil ? notice : text)
}
