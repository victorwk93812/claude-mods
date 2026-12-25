// Checks where the map puts its concepts: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { arrange, boundsOf } from './page/arrange.mjs'

let seed = 7
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
/** `count` concepts, most of them under another. */
function graph(count) {
  const items = [], links = []
  for (let i = 0; i < count; i++) {
    items.push({ id: `c${i}`, width: 40 + Math.floor(random() * 150), size: 7 + random() * 7 })
    if (i > 3 && random() < .9) links.push({ a: `c${Math.floor(random() * i)}`, b: `c${i}`, isRelated: false })
    if (i > 5 && random() < .2) links.push({ a: `c${Math.floor(random() * i)}`, b: `c${i}`, isRelated: true })
  }
  return { items, links }
}
const isFine = ({ x, y }) => Number.isFinite(x) && Number.isFinite(y)

test('every concept gets a place of its own, and the same one every time', () => {
  for (const count of [0, 1, 2, 7, 60, 200]) {
    const { items, links } = graph(count)
    const places = arrange(items, links)
    assert.equal(places.size, count)
    assert.ok([...places.values()].every(isFine))
    assert.deepEqual([...arrange(items, links)], [...places])
    const all = items.map(one => ({ ...one, ...places.get(one.id) }))
    const over = all.flatMap((a, i) => all.slice(i + 1).filter(b => Math.hypot(a.x - b.x, a.y - b.y) < a.size + b.size + 4))
    assert.equal(over.length, 0, `${count}: ${over.length} on top of another`)
  }
})

test('one that has a place keeps it when others come', () => {
  const { items, links } = graph(40)
  const places = arrange(items.slice(0, 30), links.filter(({ a, b }) => +a.slice(1) < 30 && +b.slice(1) < 30))
  const next = arrange(items.map(one => ({ ...one, ...places.get(one.id) })), links)
  for (const [id, { x, y }] of places) assert.deepEqual([Math.round(next.get(id).x), Math.round(next.get(id).y)], [Math.round(x), Math.round(y)], id)
  assert.ok([...next.values()].every(isFine))
})

test('odd graphs are no trouble: loops, links to nowhere, and many at once', () => {
  const items = ['a', 'b', 'c'].map(id => ({ id, width: 50, size: 8 }))
  const places = arrange(items, [{ a: 'a', b: 'b' }, { a: 'b', b: 'c' }, { a: 'c', b: 'a' }])
  assert.ok([...places.values()].every(isFine))
  const { left, right, top, bottom } = boundsOf(items.map(one => ({ ...one, ...places.get(one.id) })))
  assert.ok(right > left && bottom > top)
  const from = performance.now()
  const { items: many, links } = graph(600)
  assert.equal(arrange(many, links).size, 600)
  assert.ok(performance.now() - from < 5000)
})
