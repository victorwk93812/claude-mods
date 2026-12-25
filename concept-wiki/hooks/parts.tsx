import type { Elements, RenderElement, RenderInput, UiPressArgument } from 'claude-code'

import type { ConceptNode, Graph } from '../types'
import type { Host } from './host'
import * as act from './actions'
import { ahead, allNodes, dueNodes, isDue, isRecalled, isUnsure } from './graph'
import { columnsOf, cutTo } from './room'

// What the pane's views share, so that they look like one thing. Each takes the
// element table `t` of the surface it is drawn on.

export type PaneInput = RenderInput<'Pane'>
export type Table = Elements['terminal']
export type Drawn = RenderElement | false | undefined
type Press = (press: UiPressArgument) => void | Promise<unknown>

export type Size = {
  columns: number
  rows: number
  /** Too few rows for blank lines and facts. */
  isLow: boolean
}

export const sizeOf = (e: PaneInput): Size => {
  const { bodyColumns: columns, scroll } = e.props
  return { columns, rows: scroll.bodyRows, isLow: scroll.bodyRows < 16 }
}

const LINE = 'subtle'
const ACCENT = 'suggestion'
/** Lies under what the person wrote, what they point at, and where they type. */
export const GROUND = 'userMessageBackground'

/** Each sign goes with a word wherever there is room for one. */
export const SIGN = { due: '●', unsure: '?', recalled: '✓' }

export type Fact = { sign?: string; color?: string; words: string }

/** As many of the facts, from the first, as fit on one row. */
export function fitFacts(facts: readonly Fact[], room: number): Fact[] {
  const kept: Fact[] = []
  let used = 0
  for (const fact of facts) {
    used += (kept.length ? 3 : 0) + (fact.sign ? 2 : 0) + columnsOf(fact.words)
    if (used > room) break
    kept.push(fact)
  }
  return kept
}

export function factLine(t: Table, facts: readonly Fact[], room: number) {
  const { Text } = t
  return (
    <Text wrap="truncate">
      {fitFacts(facts, room).map((fact, i) => (
        <Text>
          {i > 0 && <Text color={LINE}> · </Text>}
          {fact.sign && <Text color={fact.color}>{fact.sign} </Text>}
          <Text dimColor>{fact.words}</Text>
        </Text>
      ))}
    </Text>
  )
}

/** The line under a header; the part under the view that is open is heavy. */
function rule(t: Table, room: number, from = 0, size = 0) {
  const { Text } = t
  return (
    <Text wrap="truncate" color={LINE}>
      {'─'.repeat(from)}<Text color={ACCENT}>{'━'.repeat(size)}</Text>{'─'.repeat(Math.max(0, room - from - size))}
    </Text>
  )
}

/** A header's two rows, and a third for the facts when they don't fit beside its words. */
function headed(t: Table, size: Size, words: Drawn, used: number, line: Drawn, facts: readonly Fact[]) {
  const { Box } = t
  const wanted = facts.reduce((sum, f) => sum + columnsOf(f.words) + (f.sign ? 5 : 3), 0)
  const isBeside = facts.length > 0 && used + wanted <= size.columns
  return (
    <Box flexDirection="column" flexShrink={0} marginBottom={size.isLow ? 0 : 1}>
      <Box justifyContent="space-between">
        {words}
        {isBeside && factLine(t, facts, wanted)}
      </Box>
      {line}
      {!isBeside && !size.isLow && facts.length > 0 && factLine(t, facts, size.columns)}
    </Box>
  )
}

export type Tab = 'graph' | 'map' | 'review' | 'brief'

/** The header of the views a person can go to at any time. */
export function tabs(io: Host, t: Table, size: Size, open: Tab, due: number, facts: readonly Fact[]) {
  const { Box, Button, Text } = t
  const views: { key: Tab; word: string; count?: number; go: Press }[] = [
    { key: 'graph', word: 'Concepts', go: () => act.go(io, () => ({ view: 'graph', stack: [] })) },
    { key: 'map', word: 'Map', go: () => act.later(io, () => act.openMap(io)) },
    { key: 'review', word: 'Review', count: due, go: () => act.later(io, () => act.openReview(io)) },
    { key: 'brief', word: 'Brief', go: () => act.showBrief(io) },
  ]
  const widths = views.map(view => columnsOf(view.word) + (view.count ? ` ${view.count}`.length : 0))
  const at = views.findIndex(view => view.key === open)
  const before = widths.slice(0, at).reduce((sum, width) => sum + width + 3, 0)
  const words = (
    <Box columnGap={3} flexShrink={0}>
      {views.map(({ key, word, count, go }) => (
        <Button key={key} plain onPress={go}>
          {key === open ? <Text bold color={ACCENT}>{word}</Text> : <Text dimColor>{word}</Text>}
          {count ? <Text color={ACCENT}> {count}</Text> : ''}
        </Button>
      ))}
    </Box>
  )
  const used = widths.reduce((sum, width) => sum + width + 3, 0)
  return headed(t, size, words, used, rule(t, size.columns, before, widths[at]), facts)
}

export type Step = { key: string; title: string; go: Press }

/** The steps to show when not all fit: the last ones, the rest as one sign. */
export function fitSteps<T extends { title: string }>(steps: readonly T[], room: number): T[] {
  const kept: T[] = []
  let used = 0
  for (const step of [...steps].reverse()) {
    used += columnsOf(step.title) + 3
    // Room for the sign, unless this is the first step and nothing is left out.
    if (used + (kept.length + 1 < steps.length ? 4 : 0) > room) break
    kept.unshift(step)
  }
  return kept
}

/** The header of what is open inside a view: the way back, and where it is. */
export function trail(t: Table, size: Size, back: Step, steps: readonly Step[], title: string, facts: readonly Fact[]) {
  const { Box, Button, Text } = t
  const lead = columnsOf(back.title) + 5
  const last = cutTo(title, Math.max(8, size.columns - lead - (steps.length ? 4 : 0)))
  const short = steps.map(step => ({ ...step, title: cutTo(step.title, 22) }))
  const kept = fitSteps(short, size.columns - lead - columnsOf(last))
  const between = <Text color={LINE}> › </Text>
  const words = (
    <Box flexShrink={0}>
      <Button key={back.key} plain onPress={back.go}><Text color={ACCENT}>‹ {back.title}</Text></Button>
      {between}
      {kept.length < short.length && <Text dimColor>…{between}</Text>}
      {kept.map(step => (
        <Box flexShrink={0}>
          <Button key={step.key} plain dimColor onPress={step.go}>{step.title}</Button>
          {between}
        </Box>
      ))}
      <Text bold>{last}</Text>
    </Box>
  )
  return headed(t, size, words, size.columns, rule(t, size.columns), facts)
}

/** What the graph holds, with what each sign in the list means. */
export function graphFacts(value: Graph, project: string, now: number): Fact[] {
  const nodes = allNodes(value)
  const count = nodes.length
  const due = dueNodes(value, now).length
  const unsure = nodes.filter(isUnsure).length
  const recalled = nodes.filter(isRecalled).length
  return [
    { words: cutTo(project, 16) },
    { words: count === 1 ? '1 concept' : `${count} concepts` },
    ...(due ? [{ sign: SIGN.due, color: ACCENT, words: `${due} due` }] : []),
    ...(unsure ? [{ sign: SIGN.unsure, color: 'warning', words: `${unsure} unclear` }] : []),
    ...(recalled ? [{ sign: SIGN.recalled, color: 'success', words: `${recalled} recalled` }] : []),
  ]
}

export function nodeFacts(node: ConceptNode, now: number): Fact[] {
  const { open, review, questions } = node
  return [
    ...(isDue(node, now) ? [{ sign: SIGN.due, color: ACCENT, words: 'due for review' }] : []),
    ...(open.length ? [{ sign: SIGN.unsure, color: 'warning', words: open.length === 1 ? '1 open point' : `${open.length} open points` }]
      : node.isUnclear ? [{ sign: SIGN.unsure, color: 'warning', words: 'marked unclear' }] : []),
    { words: questions === 1 ? '1 question' : `${questions} questions` },
    ...(review && review.due > now ? [{ words: `review ${ahead(review.due, now)}` }] : []),
  ]
}

/** The one thing to press, where there is one. With the keys or the pointer on it, the terminal swaps its two colors. */
export function main(t: Table, key: string, words: string, go: Press) {
  const { Button, Text } = t
  return <Button key={key} plain onPress={go}><Text bold color={ACCENT} backgroundColor={GROUND}> {words} </Text></Button>
}

/** Something else that can be done. */
export function side(t: Table, key: string, words: string, go: Press) {
  const { Button } = t
  return <Button key={key} plain dimColor onPress={go}>{words}</Button>
}

/** One quiet row of things to do, the most useful first; it wraps in a narrow pane. */
export function actions(t: Table, size: Size, ...buttons: Drawn[]) {
  const { Box } = t
  return (
    <Box flexShrink={0} flexWrap="wrap" columnGap={size.columns < 52 ? 2 : 3} marginTop={size.isLow ? 0 : 1}>
      {buttons}
    </Box>
  )
}

/** Where to type, at the foot of a view. */
export function field(
  t: Table,
  size: Size,
  key: string,
  placeholder: string,
  submitLabel: string,
  isFirst: boolean,
  send: (text: string) => void,
) {
  const { Box, Input, Text } = t
  return (
    <Box flexShrink={0} backgroundColor={GROUND} paddingX={1} marginTop={size.isLow ? 0 : 1} marginRight={1}>
      <Text color={ACCENT}>› </Text>
      <Box width={Math.max(10, size.columns - 5)}>
        <Input
          key={key}
          {...(isFirst ? { autoFocus: true as const } : {})}
          placeholder={cutTo(placeholder, size.columns - 5)}
          submitLabel={submitLabel}
          value=""
          onSubmit={text => {
            if (text.trim()) send(text.trim())
          }}
        />
      </Box>
    </Box>
  )
}

/** Words from elsewhere, with a bar at their side. */
export function passage(t: Table, words: string, maxLines: number) {
  const { Box, Text } = t
  return (
    <Box paddingLeft={2} flexShrink={0}>
      <Box position="absolute" top={0} bottom={0} left={0} width={1} overflow="hidden">
        <Text color={ACCENT}>{Array(maxLines).fill('▎').join('\n')}</Text>
      </Box>
      <Text italic dimColor maxLines={maxLines}>{words}</Text>
    </Box>
  )
}

/** What the person wrote. */
export function mine(t: Table, words: Drawn) {
  const { Box, Text } = t
  return (
    <Box backgroundColor={GROUND} paddingX={1} flexShrink={0}>
      <Box width={2} flexShrink={0}><Text color={ACCENT}>›</Text></Box>
      <Box flexDirection="column" flexShrink={1} flexGrow={1}>{words}</Box>
    </Box>
  )
}
