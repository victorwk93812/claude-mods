import { expect, test } from 'claude-code/testing'

import type { ConceptNode, Graph } from '../types'
import {
  DAY, cleanGraph, findNode, linkTerms, newNode, nodeOf, passageOf, plainTerms, schedule, slug, termOf, treeRows,
} from './graph'
import { looksConceptual, splitQuote, toMessages } from './ask'
import { composeNode, parseNode } from './store'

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
