import { expect, test } from 'claude-code/testing'

import type { ConceptNode, Graph } from '../types'
import {
  DAY, age, ahead, cleanGraph, findNode, latest, linkTerms, newNode, nextReview, nodeOf, passageOf, plainTerms, schedule,
  slug, termOf, treeRows,
} from './graph'
import { looksConceptual, splitQuote, toMessages } from './ask'
import { fitFacts, fitSteps } from './parts'
import { columnsOf, cutTo, rowsOf } from './room'
import { composeNode, parseNode } from './store'
import { placeDetails, planCard, rowsIn } from './views'

const graphOf = (...nodes: ConceptNode[]): Graph => ({
  version: 1,
  nodes: Object.fromEntries(nodes.map(n => [n.id, n])),
})

test('a slug is safe as a file name, in any script', () => {
  expect(slug('Pin<P> & Unpin')).toBe('pin-p-unpin')
  expect(slug('../../etc/passwd')).toBe('etc-passwd')
  expect(slug('張量 收縮')).toBe('張量-收縮')
  expect(slug('***')).toBe('')
})

test('an alias finds its concept, an inherited name finds nothing', () => {
  const graph = graphOf({ ...newNode('Backpressure', {}, 1), aliases: ['Flow control'] })
  expect(findNode(graph, 'flow  CONTROL')?.id).toBe('backpressure')
  expect(findNode(graph, 'constructor')).toBeUndefined()
  expect(nodeOf(graph, '__proto__')).toBeUndefined()
})

test('a graph from a file keeps no node whose id could leave the folder', () => {
  const graph = cleanGraph({ nodes: { x: { id: '../x', title: 'x' }, ok: { id: 'ok', title: 'Ok' } } })
  expect(Object.keys(graph!.nodes)).toEqual(['ok'])
})

test('the tree shows separate roots, lost parents and loops, each once', () => {
  const a = newNode('A', { parent: 'b' }, 1)
  const b = newNode('B', { parent: 'a' }, 2)
  const c = newNode('C', { parent: 'gone' }, 3)
  const d = newNode('D', { parent: 'c' }, 4)
  expect(treeRows(graphOf(a, b, c, d), []).map(r => `${r.node.id}${r.depth}`).sort()).toEqual(['a1', 'b0', 'c0', 'd1'])
  expect(treeRows(graphOf(c, d), ['c']).map(r => r.node.id)).toEqual(['c'])
})

test('the lines of the tree lead to each concept', () => {
  const rows = treeRows(graphOf(
    newNode('A', {}, 1), newNode('B', { parent: 'a' }, 2), newNode('C', { parent: 'b' }, 3),
    newNode('D', { parent: 'a' }, 4), newNode('E', { parent: 'd' }, 5),
  ), [])
  expect(rows.map(r => `${r.guide}${r.node.id}`)).toEqual(['a', '├─b', '│ └─c', '└─d', '  └─e'])
})

test('the last opened concept and the next review are found', () => {
  const at = (title: string, visited: number, due: number) =>
    ({ ...newNode(title, {}, 1), visited, summary: 'x', review: { level: 1, due } })
  const graph = graphOf(at('A', 5, 100), at('B', 9, 300), at('C', 7, 200))
  expect(latest(graph)?.id).toBe('b')
  expect(nextReview(graph, 150)?.id).toBe('c')
  expect(latest(graphOf())).toBeUndefined()
  expect([0, 30_000, 5 * 60_000, 3 * 3_600_000, 3 * DAY, 70 * DAY, 800 * DAY].map(t => age(1, 1 + t)))
    .toEqual(['now', 'now', '5m', '3h', '3d', '2mo', '2y'])
  expect(age(0, DAY)).toBe('')
  expect([ahead(0, 1), ahead(DAY, 0), ahead(2.5 * DAY, 0)]).toEqual(['now', 'in a day', 'in 3 days'])
})

test('wide letters and emoji count for two columns', () => {
  expect(['abc', '張量', 'テンソル', 'a🌐b', 'e\u0301', '👩‍🔬', '☁️', '🇹🇼', ''].map(columnsOf)).toEqual([3, 4, 8, 4, 1, 2, 2, 2, 0])
  expect(cutTo('Tensor network', 14)).toBe('Tensor network')
  expect(cutTo('Tensor network', 8)).toBe('Tensor…')
  expect(cutTo('張量收縮', 6)).toBe('張量…')
  for (const room of [1, 2, 3, 5, 9, 20]) {
    for (const text of ['Tensor network', '張量 收縮的順序', '🌐🌐🌐 a']) expect(columnsOf(cutTo(text, room)) <= room).toBe(true)
  }
  expect([rowsOf('', 10), rowsOf('one two three', 7), rowsOf('abcdefghij', 4), rowsOf('a\n\nb', 9)]).toEqual([1, 2, 3, 3])
})

test('details take no more rows than they are given, and give up the least first', () => {
  const node = {
    ...newNode('A', {}, 1), summary: 'word '.repeat(60).trim(), open: ['first point', 'second point'],
    related: ['b'], lastQuestion: 'why?',
  }
  for (let rows = 1; rows <= 30; rows++) expect(rowsIn(planCard(node, rows, 40)) <= rows).toBe(true)
  expect(planCard(node, 6, 40)).toMatchObject({ summary: 3, points: [1, 1], hasFacts: false, hasAsked: false })
  expect(planCard(node, 30, 40)).toEqual({ summary: 8, points: [1, 1], hasFacts: true, hasRelated: true, hasAsked: true, gaps: 2 })
})

test('details go under a short list, below a long one, and nowhere in a low pane', () => {
  expect(placeDetails(32, 1, 14)).toEqual({ height: 14, isUnder: true })
  expect(placeDetails(32, 22, 14)).toEqual({ height: 9, isUnder: true })
  expect(placeDetails(32, 60, 14)).toEqual({ height: 9, isUnder: false })
  expect(placeDetails(9, 20, 14)).toEqual({ height: 0, isUnder: false })
  expect(placeDetails(32, 0, 0).isUnder).toBe(false)
  for (let list = 0; list < 80; list++) {
    const { height, isUnder } = placeDetails(30, list, 14)
    expect(isUnder ? list + 1 + height <= 30 : height <= 9).toBe(true)
  }
})

test('a header leaves out what does not fit: the last facts, the first steps', () => {
  const facts = [{ words: 'net' }, { sign: '●', words: '3 due' }, { words: '9 concepts' }]
  expect([3, 12, 13, 25, 26].map(room => fitFacts(facts, room).length)).toEqual([1, 1, 2, 2, 3])
  const steps = ['One', 'Two', 'Three'].map(title => ({ title }))
  expect(fitSteps(steps, 20).map(s => s.title)).toEqual(['One', 'Two', 'Three'])
  expect(fitSteps(steps, 19).map(s => s.title)).toEqual(['Two', 'Three'])
  expect(fitSteps(steps, 5)).toEqual([])
})

test('terms become links outside code, and a link gives its term back', () => {
  const { text, links } = linkTerms('A [[Mutex (async)]] and `a[[0]]`\n```\nx[[1]]\n```')
  expect(links).toHaveLength(1)
  expect(termOf(links[0]!)).toBe('Mutex (async)')
  expect(text).toContain('`a[[0]]`')
  expect(text).toContain('x[[1]]')
  expect(termOf('https://example.com/?t=x')).toBeUndefined()
  expect(plainTerms('A [[Mutex]]')).toBe('A Mutex')
  expect(passageOf(['one\n\nthe [[Mutex]] here'], 'Mutex')).toBe('the Mutex here')
})

test('review steps out on a good answer and starts over on a miss', () => {
  expect(schedule(0, 'got', 0)).toEqual({ level: 1, due: 3 * DAY })
  expect(schedule(2, 'partly', 0)).toEqual({ level: 2, due: 7 * DAY })
  expect(schedule(4, 'got', 0)).toEqual({ level: 4, due: 35 * DAY })
  expect(schedule(3, 'missed', 0)).toEqual({ level: 0, due: 1 * DAY })
})

test('a note reads back as it was written', () => {
  const node = { ...newNode('Pin: "why"', { quote: 'a\n---\nb' }, 5), summary: 'line\nline: two' }
  const turns = [
    { role: 'user' as const, kind: 'chat' as const, at: '2026-01-01T00:00:00.000Z', text: 'why?\n### not a header' },
    { role: 'assistant' as const, kind: 'dig' as const, at: '2026-01-01T00:00:01.000Z', text: 'because\n\n---\n[[Unpin]]' },
  ]
  const back = parseNode(composeNode(node, turns))
  expect(back.node).toEqual(node)
  expect(back.turns).toEqual(turns)
})

test('only questions and quotes are worth a look', () => {
  expect(looksConceptual('what is backpressure?', '')).toBe(true)
  expect(looksConceptual('這個是什麼意思', '')).toBe(true)
  expect(looksConceptual('run the tests and fix what fails', '')).toBe(false)
  expect(looksConceptual('meaning?', 'try_send')).toBe(true)
  expect(splitQuote('> a\n> b\nwhy?')).toEqual({ quote: 'a\nb', rest: 'why?' })
})

test('messages open with the user and take turns', () => {
  const turn = (role: 'user' | 'assistant', text: string) => ({ role, text, kind: 'chat' as const, at: '' })
  const messages = toMessages('intro', [turn('assistant', 'x'), turn('user', 'a'), turn('user', 'b'), turn('assistant', 'c')])
  expect(messages.map(m => `${m.role}${m.content.length}`)).toEqual(['user3', 'assistant1'])
})
