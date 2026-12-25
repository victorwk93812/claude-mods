// Finds places for the concepts on the map: families around their first concept, and
// no name over another. The same concepts always come out the same.

const REST = 104
const REACH = 340
const STEPS = 280

/** The room a concept takes around its place: its dot, with its name below. */
const boxOf = ({ width, size }) => ({ x: Math.max(width / 2, size) + 9, top: size + 7, bottom: size + 25 })

/** Each tree laid out in rings about its root, the largest first and the others around it. */
function startAt(items, childrenOf, roots) {
  const weights = new Map()
  const weigh = (one, seen) => {
    if (seen.has(one)) return 0
    seen.add(one)
    const weight = childrenOf(one).reduce((sum, child) => sum + weigh(child, seen), 0) || 1
    weights.set(one, weight)
    return weight
  }
  const seen = new Set()
  const trees = roots.map(root => ({ root, weight: weigh(root, seen) })).sort((a, b) => b.weight - a.weight)
  // What is left sits in a loop of parents.
  for (const one of items) if (!seen.has(one)) trees.push({ root: one, weight: weigh(one, seen) })
  const put = new Set()
  const spread = (one, x, y, from, to, ring) => {
    if (put.has(one)) return
    put.add(one)
    const angle = (from + to) / 2
    one.x = x + Math.cos(angle) * ring * REST
    one.y = y + Math.sin(angle) * ring * REST * .8
    let at = from
    for (const child of childrenOf(one)) {
      const part = ((to - from) * weights.get(child)) / weights.get(one)
      spread(child, x, y, at, at + part, ring + 1)
      at += part
    }
  }
  let taken = 0
  trees.forEach(({ root, weight }, i) => {
    const size = REST * (1 + Math.sqrt(weight))
    const far = i ? Math.sqrt(taken) + size * .7 : 0
    spread(root, Math.cos(i * 2.4) * far * 1.25, Math.sin(i * 2.4) * far * .8, i, i + Math.PI * 2, 0)
    taken += size * size * .8
  })
}

/** Every pair of neighbours, found by the squares of a grid they are in. */
function eachPair(items, reach, work) {
  const cells = new Map()
  const at = (x, y) => x * 73_856_093 + y * 19_349_663
  for (const one of items) {
    one.cx = Math.floor(one.x / reach)
    one.cy = Math.floor(one.y / reach)
    const key = at(one.cx, one.cy)
    if (cells.has(key)) cells.get(key).push(one)
    else cells.set(key, [one])
  }
  for (const a of items) {
    for (let x = a.cx - 1; x <= a.cx + 1; x++) {
      for (let y = a.cy - 1; y <= a.cy + 1; y++) {
        for (const b of cells.get(at(x, y)) ?? []) if (b.i > a.i) work(a, b)
      }
    }
  }
}

function part(a, b, by) {
  const [one, two] = [boxOf(a), boxOf(b)]
  const dx = b.x - a.x
  const dy = b.y - a.y
  const overX = one.x + two.x - Math.abs(dx)
  const overY = (dy >= 0 ? one.bottom + two.top : one.top + two.bottom) - Math.abs(dy)
  if (overX <= 0 || overY <= 0) return
  const share = a.isKept ? 0 : b.isKept ? 1 : .5
  const isWide = overX < overY
  const push = (isWide ? overX : overY) * by * (((isWide ? dx : dy) || a.i - b.i) >= 0 ? 1 : -1)
  const axis = isWide ? 'x' : 'y'
  if (!a.isKept) a[axis] -= push * share
  if (!b.isKept) b[axis] += push * (1 - share)
}

/**
 * Gives every item its x and y. `items` are { id, width, size, x, y }: the width of the
 * name, the radius of the dot, and the place it has, if any, which it then keeps.
 * `links` are { a, b, isRelated }, by id, `a` being the parent.
 */
export function arrange(items, links) {
  const all = items.map((one, i) => ({ ...one, i, vx: 0, vy: 0, isKept: Number.isFinite(one.x) && Number.isFinite(one.y) }))
  const byId = new Map(all.map(one => [one.id, one]))
  const pairs = links.map(({ a, b, isRelated }) => ({ a: byId.get(a), b: byId.get(b), isRelated })).filter(({ a, b }) => a && b && a !== b)
  const family = pairs.filter(one => !one.isRelated)
  const children = new Map(all.map(one => [one, []]))
  for (const { a, b } of family) children.get(a).push(b)
  const isNew = !all.some(one => one.isKept)
  if (isNew) {
    const below = new Set(family.map(one => one.b))
    startAt(all, one => children.get(one), all.filter(one => !below.has(one)))
  } else {
    // A new one starts beside its parent, or else below all that is there.
    const low = Math.max(...all.filter(one => one.isKept).map(one => one.y))
    for (const one of all) {
      if (one.isKept) continue
      const near = pairs.find(pair => pair.b === one && Number.isFinite(pair.a.x))?.a
      const angle = one.i * 2.4
      one.x = (near?.x ?? 0) + Math.cos(angle) * REST * .8
      one.y = (near ? near.y : low + REST) + Math.sin(angle) * REST * .6
    }
  }
  const degree = new Map(all.map(one => [one, 0]))
  for (const { a, b } of pairs) for (const one of [a, b]) degree.set(one, degree.get(one) + 1)
  const steps = isNew ? STEPS : 90
  for (let step = 0; step < steps; step++) {
    const heat = (1 - step / steps) ** 1.5
    eachPair(all, REACH, (a, b) => {
      const dx = b.x - a.x || (a.i - b.i) * .01
      const dy = b.y - a.y || .01
      const far = Math.max(400, dx * dx + dy * dy)
      if (far > REACH * REACH) return
      const push = (900 * heat) / far
      a.vx -= dx * push
      a.vy -= dy * push
      b.vx += dx * push
      b.vy += dy * push
    })
    for (const { a, b, isRelated } of pairs) {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const far = Math.hypot(dx, dy) || 1
      const pull = ((far - REST) / far) * heat * (isRelated ? .05 : .7 / Math.min(degree.get(a), degree.get(b)))
      const share = degree.get(b) / (degree.get(a) + degree.get(b))
      a.vx += dx * pull * share
      a.vy += dy * pull * share
      b.vx -= dx * pull * (1 - share)
      b.vy -= dy * pull * (1 - share)
    }
    for (const one of all) {
      if (!one.isKept) {
        one.x += one.vx - one.x * .012 * heat
        one.y += one.vy - one.y * .022 * heat
      }
      one.vx *= .55
      one.vy *= .55
    }
    if (step > steps / 3) eachPair(all, REACH, (a, b) => part(a, b, .5))
  }
  for (let i = 0; i < 60; i++) eachPair(all, REACH, (a, b) => part(a, b, .8))
  const middle = { x: 0, y: 0 }
  if (isNew && all.length) {
    const { left, right, top, bottom } = boundsOf(all)
    middle.x = (left + right) / 2
    middle.y = (top + bottom) / 2
  }
  return new Map(all.map(one => [one.id, { x: one.x - middle.x, y: one.y - middle.y }]))
}

/** The edges of all of them together, names included. */
export function boundsOf(items) {
  const bounds = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity }
  for (const one of items) {
    const box = boxOf(one)
    bounds.left = Math.min(bounds.left, one.x - box.x)
    bounds.right = Math.max(bounds.right, one.x + box.x)
    bounds.top = Math.min(bounds.top, one.y - box.top)
    bounds.bottom = Math.max(bounds.bottom, one.y + box.bottom)
  }
  return bounds
}
