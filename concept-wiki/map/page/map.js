// The map: the concepts as dots, with lines between them.
const svg = $('map'), world = $('world'), card = $('card')
const LIMIT = { min: .12, max: 4 }
const PAD = 28
const MAX_NAME = 28

let edges = [], view = { x: 0, y: 0, k: 1 }
// What the map was last drawn from, and how large its names and dots were made.
let drawnFrom = '', drawnAt = 0
// Whether it was ever fitted into view, and whether all of it is in view since.
let isFitted = false, isWhole = false
let stopMoving = () => undefined
let lifted = null

const groundSize = () => ({ width: svg.clientWidth || innerWidth, height: svg.clientHeight || innerHeight })
const isDue = ({ due, summary }) => due !== null && due <= Date.now() && !!summary
const isUnclear = ({ isUnclear, open }) => isUnclear || !!open?.length
const short = title => (title.length > MAX_NAME ? `${title.slice(0, MAX_NAME - 1).trimEnd()}…` : title)

function clearMap() {
  stopMoving()
  edges = []
  lifted = null
  drawnFrom = ''
  isFitted = isWhole = false
  view = { x: innerWidth / 2, y: innerHeight / 2, k: 1 }
  for (const name of ['edges', 'nodes']) $(name).replaceChildren()
  svg.classList.remove('is-lifting')
  card.hidden = true
}

/** Draws the concepts, each where it was the last time. */
function drawMap() {
  const now = JSON.stringify([...nodes.values()].map(one => one.data))
  if (now === drawnFrom || !isMapShown()) return
  drawnFrom = now
  drawnAt = 0
  edges = []
  lifted = null
  const held = document.activeElement?.concept
  $('edges').replaceChildren()
  $('nodes').replaceChildren()
  const pairs = new Set()
  const link = (a, b, isRelated) => {
    const pair = [a, b].sort().join('\n')
    if (a === b || !nodes.has(a) || !nodes.has(b) || pairs.has(pair)) return
    pairs.add(pair)
    edges.push({ a: nodes.get(a), b: nodes.get(b), isRelated, el: drawing('line', $('edges'), `edge${isRelated ? ' is-related' : ''}`) })
  }
  for (const { data } of nodes.values()) if (data.parent) link(data.parent, data.id, false)
  for (const { data } of nodes.values()) for (const id of data.related ?? []) link(data.id, id, true)
  for (const node of nodes.values()) drawNode(node)
  for (const node of nodes.values()) node.width = node.label.getComputedTextLength?.() || 7.2 * short(node.data.title).length
  const known = keptObject(`places-${place}`)
  for (const [id, node] of nodes) {
    const [x, y] = Array.isArray(known[id]) ? known[id] : [node.x, node.y]
    if (Number.isFinite(x) && Number.isFinite(y)) [node.x, node.y] = [x, y]
  }
  settle()
  rove(nodes.get(shown) ?? nodes.values().next().value)
  markOpen()
  if (isFitted) draw(true)
  if (!isFitted || isWhole) fit()
  if (held) nodes.get(held)?.el.focus({ preventScroll: true })
}

/** Finds a place for those that have none, and keeps them all. */
function settle() {
  const all = [...nodes.values()]
  if (all.every(node => Number.isFinite(node.x))) return
  const isNew = !all.some(node => Number.isFinite(node.x))
  const places = arrange(
    all.map(({ data, x, y, width, size }) => ({ id: data.id, x, y, width, size })),
    edges.map(({ a, b, isRelated }) => ({ a: a.data.id, b: b.data.id, isRelated })),
  )
  for (const node of all) if (isNew || !Number.isFinite(node.x)) Object.assign(node, places.get(node.data.id))
  keepPlaces()
}
function keepPlaces() {
  if (nodes.size) keep(`places-${place}`, JSON.stringify(Object.fromEntries([...nodes].map(([id, { x, y }]) => [id, [Math.round(x), Math.round(y)]]))))
}

function drawNode(node) {
  const { data } = node
  const g = drawing('g', $('nodes'), `node${isUnclear(data) ? ' is-unclear' : ''}${isDue(data) ? ' is-due' : ''}${data.parent ? '' : ' is-first'}`)
  g.setAttribute('tabindex', '-1')
  g.setAttribute('role', 'button')
  g.setAttribute('aria-label', [data.title, isUnclear(data) && 'still unclear', isDue(data) && 'due for review'].filter(Boolean).join(', '))
  node.size = 6.5 + Math.min(7, Math.sqrt(data.questions || 0) * 2)
  // Dots and names keep their size while the map is made larger or smaller around them.
  node.inside = drawing('g', g)
  node.hit = drawing('circle', node.inside, 'hit')
  if (isDue(data)) node.ring = drawing('circle', node.inside, 'ring')
  node.dot = drawing('circle', node.inside, 'dot')
  node.label = drawing('text', node.inside)
  node.label.setAttribute('text-anchor', 'middle')
  node.label.textContent = short(data.title)
  node.el = g
  g.concept = data.id
  // A finger has no hover, and its card would stay behind.
  g.addEventListener('pointerenter', e => {
    if (e.pointerType !== 'mouse' || fingers.size) return
    lift(node)
    showCard(node)
  })
  g.addEventListener('pointerleave', () => {
    lift(null)
    card.hidden = true
  })
  g.addEventListener('focus', () => {
    rove(node)
    if (!g.matches(':focus-visible')) return
    lift(node)
    bringIn(node)
    showCard(node)
  })
  g.addEventListener('blur', () => {
    lift(null)
    card.hidden = true
  })
  g.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openChat(data.id)
    } else if (/^Arrow/.test(e.key)) {
      e.preventDefault()
      nextTo(node, e.key.slice(5))?.el.focus({ focusVisible: true, preventScroll: true })
    }
  })
}

/** One concept alone is a stop for Tab. The arrows lead from it to the others. */
let stopAt = null
function rove(node) {
  stopAt?.el?.setAttribute('tabindex', '-1')
  stopAt = node
  node?.el?.setAttribute('tabindex', '0')
}
const WAYS = { Left: [-1, 0], Right: [1, 0], Up: [0, -1], Down: [0, 1] }
function nextTo(node, way) {
  const [wx, wy] = WAYS[way]
  let best, least = Infinity
  for (const one of nodes.values()) {
    const dx = one.x - node.x, dy = one.y - node.y
    const ahead = dx * wx + dy * wy, aside = Math.abs(dx * wy) + Math.abs(dy * wx)
    if (one === node || ahead <= 0 || aside > ahead * 2) continue
    if (ahead + aside * 1.5 < least) [best, least] = [one, ahead + aside * 1.5]
  }
  return best
}

/** Lifts a concept with its neighbours out of the rest. */
function lift(node) {
  if (node === lifted) return
  lifted = node
  const near = new Set(node ? [node] : [])
  for (const { a, b, el } of edges) {
    const isNear = a === node || b === node
    el.classList.toggle('is-near', isNear)
    if (isNear) near.add(a === node ? b : a)
  }
  for (const one of nodes.values()) {
    one.isNear = near.has(one)
    one.el?.classList.toggle('is-near', one.isNear)
  }
  svg.classList.toggle('is-lifting', !!node)
  placeNames()
}
function markOpen() {
  for (const [id, node] of nodes) {
    node.el?.classList.toggle('is-open', id === shown)
    if (id === shown) node.el?.setAttribute('aria-current', 'true')
    else node.el?.removeAttribute('aria-current')
  }
  drawnAt = 0
  if (isMapShown() && nodes.size && isFitted) draw()
}

function showCard({ data, el }) {
  const add = (tag, text, name) => card.append(element(tag, name, text))
  card.replaceChildren()
  add('strong', data.title)
  add('p', data.summary || 'No summary yet.')
  if (data.lastQuestion) add('p', `Last asked: ${data.lastQuestion}`, 'soft')
  if (data.open?.length) add('p', `Unclear: ${data.open.join('; ')}`, 'soft')
  add('p', factsOf(data), 'soft')
  card.hidden = false
  const { x, y } = besideNode(el.getBoundingClientRect(), card.getBoundingClientRect())
  card.style.left = `${x}px`
  card.style.top = `${y}px`
}
/** Where the card covers the fewest of the neighbours, or of the others: under, over, or to a side. */
function besideNode(at, box) {
  const { left, top } = svg.getBoundingClientRect()
  const middle = { x: at.left + at.width / 2 - box.width / 2, y: at.top + at.height / 2 - box.height / 2 }
  const within = ({ x, y }) => ({ x: Math.max(8, Math.min(x, innerWidth - box.width - 8)), y: Math.max(8, Math.min(y, innerHeight - box.height - 8)) })
  const costOf = ({ x, y }) => [...nodes.values()].reduce((sum, node) => {
    const nx = left + view.x + node.x * view.k, ny = top + view.y + node.y * view.k
    const isUnder = nx > x - 24 && nx < x + box.width + 24 && ny > y - 24 && ny < y + box.height + 12
    return sum + (isUnder ? (node === lifted ? 50 : node.isNear ? 10 : 1) : 0)
  }, 0)
  const [under, over, start, end] = [at.bottom + 6, at.top - box.height - 6, at.left, at.right - box.width]
  const spots = [
    { x: middle.x, y: under }, { x: middle.x, y: over }, { x: start, y: under }, { x: end, y: under },
    { x: at.right + 10, y: middle.y }, { x: at.left - box.width - 10, y: middle.y }, { x: start, y: over }, { x: end, y: over },
  ].map(within)
  return spots.map(spot => ({ spot, cost: costOf(spot) })).sort((a, b) => a.cost - b.cost)[0].spot
}
const factsOf = data => `${plural(data.questions, 'question')}, opened ${new Date(data.visited).toLocaleDateString([], { dateStyle: 'medium' })}`

/** Puts all in its place. With `isMoved` the concepts have moved, and not only the view. */
function draw(isMoved = false) {
  world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`)
  if (drawnAt !== view.k) {
    const by = Math.max(.5, Math.min(1.35, view.k ** .5))
    for (const node of nodes.values()) {
      const r = node.size * by
      node.radius = r
      node.inside.setAttribute('transform', `scale(${1 / view.k})`)
      node.hit.setAttribute('r', Math.max(r + 8, isTouch() ? 22 : 0))
      node.dot.setAttribute('r', r)
      node.ring?.setAttribute('r', r + 4)
      // The open one has a wide ring around it.
      node.label.setAttribute('y', r + (node.data.id === shown ? 23 : 16))
    }
    drawnAt = view.k
    isMoved = true
  }
  if (isMoved) {
    for (const node of nodes.values()) node.el.setAttribute('transform', `translate(${node.x} ${node.y})`)
    for (const { a, b, el } of edges) {
      el.setAttribute('x1', a.x); el.setAttribute('y1', a.y)
      el.setAttribute('x2', b.x); el.setAttribute('y2', b.y)
    }
  }
  placeNames()
}

let isNaming = false
/** Leaves out the names that would lie over another, or over a dot. The likelier wanted come first. */
function placeNames() {
  if (isNaming) return
  isNaming = true
  requestAnimationFrame(() => {
    isNaming = false
    const { width, height } = groundSize()
    const taken = new Map()
    const cellsOf = ([left, top, right, bottom]) => {
      const cells = []
      for (let x = left >> 6; x <= right >> 6; x++) for (let y = top >> 6; y <= bottom >> 6; y++) cells.push(x * 4096 + y)
      return cells
    }
    const take = (box, node) => {
      for (const cell of cellsOf(box)) taken.set(cell, [...(taken.get(cell) ?? []), { box, node }])
    }
    const isFree = (box, node) => !cellsOf(box).some(cell => (taken.get(cell) ?? []).some(one =>
      one.node !== node && one.box[0] < box[2] && one.box[2] > box[0] && one.box[1] < box[3] && one.box[3] > box[1]))
    const all = []
    for (const node of nodes.values()) {
      if (!node.el) continue
      const x = view.x + node.x * view.k, y = view.y + node.y * view.k, r = node.radius
      if (x < -120 || y < -40 || x > width + 120 || y > height + 40) continue
      take([x - r, y - r, x + r, y + r], node)
      const half = node.width / 2 + 2
      const rank = (node.data.id === shown ? 1000 : 0) + (node === lifted ? 900 : 0) + (node.isNear ? 500 : 0) + (node.data.parent ? 0 : 30) + node.size
      all.push({ node, rank, box: [x - half, y + r + 5, x + half, y + r + 21] })
    }
    for (const { node, box, rank } of all.sort((a, b) => b.rank - a.rank)) {
      const isShown = isFree(box, node) || rank >= 900
      if (isShown) take(box, node)
      node.el.classList.toggle('is-nameless', !isShown)
    }
  })
}

/** The view that has all of the map in it. */
function wholeView() {
  const { width, height } = groundSize()
  const all = [...nodes.values()].filter(node => Number.isFinite(node.x))
  if (!all.length) return { x: width / 2, y: height / 2, k: 1 }
  const { left, right, top, bottom } = boundsOf(all)
  const k = Math.max(LIMIT.min, Math.min(1, (width - 2 * PAD) / (right - left), (height - 2 * PAD) / (bottom - top)))
  const round = value => Math.round(value * 100) / 100
  return { x: round(width / 2 - (left + right) / 2 * k), y: round(height / 2 - (top + bottom) / 2 * k), k }
}
function moveTo(to) {
  stopMoving()
  isWhole = false
  const from = { ...view }
  if (from.x === to.x && from.y === to.y && from.k === to.k) return draw()
  stopMoving = glide(t => {
    // Even steps in size, not in the number that gives it.
    const k = t === 1 ? to.k : from.k * (to.k / from.k) ** t
    const share = to.k === from.k ? t : (k - from.k) / (to.k - from.k)
    view = { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, k }
    draw()
  })
}
function fit() {
  if (!nodes.size || !isMapShown()) return
  if (isFitted) moveTo(wholeView())
  else {
    view = wholeView()
    draw(true)
  }
  isFitted = isWhole = true
}
/** Brings the map up to date after it was out of sight, or its room has changed. */
function refit() {
  if (!isMapShown() || !isFitted) return
  if (isWhole) fit()
  else draw()
}
/** Moves the map just so far that a concept is well within view, with its neighbours if there is room. */
function bringIn(node, isWithNear = false) {
  if (!node || !Number.isFinite(node.x) || !isMapShown()) return
  const { width, height } = groundSize()
  const near = isWithNear ? edges.filter(({ a, b }) => a === node || b === node).flatMap(({ a, b }) => [a, b]) : []
  const edge = { x: Math.min(80, width / 4), y: Math.min(56, height / 4) }
  const by = (from, k, most, edge, at) => {
    const spots = [node, ...near].map(one => from + one[at] * k)
    const [least, last] = [Math.min(...spots), Math.max(...spots)]
    const [low, high] = last - least <= most - 2 * edge ? [least, last] : [spots[0], spots[0]]
    return Math.max(edge - low, Math.min(0, most - edge - high))
  }
  const dx = by(view.x, view.k, width, edge.x, 'x'), dy = by(view.y, view.k, height, edge.y, 'y')
  if (dx || dy) moveTo({ x: view.x + dx, y: view.y + dy, k: view.k })
}
function tidy() {
  const from = new Map([...nodes].map(([id, { x, y }]) => [id, { x, y }]))
  for (const node of nodes.values()) node.x = node.y = undefined
  settle()
  const to = new Map([...nodes].map(([id, { x, y }]) => [id, { x, y }]))
  const [old, next] = [view, wholeView()]
  stopMoving()
  stopMoving = glide(t => {
    const between = (a, b) => a + (b - a) * t
    for (const [id, node] of nodes) {
      node.x = between(from.get(id)?.x ?? 0, to.get(id)?.x ?? 0)
      node.y = between(from.get(id)?.y ?? 0, to.get(id)?.y ?? 0)
    }
    view = { x: between(old.x, next.x), y: between(old.y, next.y), k: between(old.k, next.k) }
    draw(true)
  }, 320)
}

/** Moves what is under `from` to `to`, `by` times as large. */
function zoom(from, to, by) {
  stopMoving()
  isWhole = false
  const k = Math.max(LIMIT.min, Math.min(LIMIT.max, view.k * by))
  view = { x: to.x - (from.x - view.x) * k / view.k, y: to.y - (from.y - view.y) * k / view.k, k }
  draw()
}
function zoomBy(by) {
  const { width, height } = groundSize()
  const [x, y] = [width / 2, height / 2]
  const k = Math.max(LIMIT.min, Math.min(LIMIT.max, view.k * by))
  moveTo({ x: x - (x - view.x) * k / view.k, y: y - (y - view.y) * k / view.k, k })
}

// Every finger or mouse button down, where it is; and the node or the ground one holds.
const fingers = new Map()
let held = null
const between = ([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, far: Math.hypot(a.x - b.x, a.y - b.y) || 1 })
const firstTwo = () => [...fingers.values()].slice(0, 2)
const spotOf = e => {
  const { left, top } = svg.getBoundingClientRect()
  return { x: e.clientX - left, y: e.clientY - top }
}

svg.addEventListener('pointerdown', e => {
  card.hidden = true
  stopMoving()
  fingers.set(e.pointerId, spotOf(e))
  svg.setPointerCapture(e.pointerId)
  // A second finger makes it a pinch, which is no tap however it ends.
  held = fingers.size > 1
    ? { node: null, moved: Infinity }
    : { node: [...nodes.values()].find(n => n.el?.contains(e.target)), moved: 0 }
  svg.classList.add('is-moving')
})
svg.addEventListener('pointermove', e => {
  const finger = fingers.get(e.pointerId)
  if (!finger) return
  const before = firstTwo().map(one => ({ ...one }))
  const spot = spotOf(e)
  const dx = spot.x - finger.x, dy = spot.y - finger.y
  Object.assign(finger, spot)
  if (before.length > 1) {
    const from = between(before), to = between(firstTwo())
    return zoom(from, to, to.far / from.far)
  }
  held.moved += Math.hypot(dx, dy)
  if (held.node) {
    held.node.x += dx / view.k
    held.node.y += dy / view.k
    draw(true)
  } else {
    view = { ...view, x: view.x + dx, y: view.y + dy }
    isWhole = false
    draw()
  }
})
const drop = isClick => e => {
  if (!fingers.delete(e.pointerId) || fingers.size) return
  if (held.node && held.moved >= 8) keepPlaces()
  else if (isClick && held.node) openChat(held.node.data.id)
  held = null
  svg.classList.remove('is-moving')
}
svg.addEventListener('pointerup', drop(true))
svg.addEventListener('pointercancel', drop(false))
svg.addEventListener('wheel', e => {
  e.preventDefault()
  const at = spotOf(e)
  // Lines and pages come in small numbers, and a pinch on a touchpad in smaller ones.
  const by = e.deltaY * (e.deltaMode ? 24 : 1) * (e.ctrlKey ? 6 : 1)
  zoom(at, at, Math.exp(-Math.max(-240, Math.min(240, by)) * .0016))
}, { passive: false })

$('fit').addEventListener('click', () => fit())
$('tidy').addEventListener('click', tidy)
$('closer').addEventListener('click', () => zoomBy(1.5))
$('farther').addEventListener('click', () => zoomBy(1 / 1.5))
