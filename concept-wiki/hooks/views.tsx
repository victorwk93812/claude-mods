import type { ConceptNode, Deleted, Grade, Graph, Turn } from '../types'
import type { Host } from './host'
import * as act from './actions'
import { splitQuote } from './ask'
import {
  DAY, age, ago, ahead, ancestors, dueNodes, isDue, isRecalled, isUnsure, latest, linkTerms, lossOf, markTerms, nextReview,
  nodeOf, schedule, termOf, treeRows,
} from './graph'
import type { Row } from './graph'
import { drawMap } from './map-view'
import {
  GROUND, SIGN, actions, factLine, field, graphFacts, main, mine, nodeFacts, passage, side, sizeOf, tabs, trail,
} from './parts'
import type { PaneInput, Size, Table } from './parts'
import { cutTo, rowsOf } from './room'

export async function drawPane(io: Host, e: PaneInput, t: Table) {
  const { view } = await io.state.ui.get()
  const size = sizeOf(e)
  if (view === 'chat') return drawChat(io, size, t)
  if (view === 'review') return drawReview(io, size, t)
  if (view === 'brief') return drawBrief(io, size, t)
  if (view === 'docs') return drawDocs(io, size, t)
  if (view === 'map' || view === 'code') return drawMap(io, size, t)
  return drawGraph(io, size, t)
}

function terms(io: Host, t: Table, key: string, markdown: string, hasLinks: boolean) {
  const { Box, Button, Markdown, Text } = t
  const { text, links } = linkTerms(markdown)
  if (!links.length) return <Markdown text={text} />
  if (!hasLinks) {
    return (
      <Box flexDirection="column" gap={1}>
        <Markdown text={markTerms(markdown)} />
        <Box columnGap={2} flexWrap="wrap">
          <Text dimColor>Go deeper</Text>
          {links.slice(0, 12).map(termOf).filter(term => term !== undefined).map(term => (
            <Button key={`${key}-${term}`} plain onPress={() => act.openTerm(io, term)}>
              <Text color="suggestion">{cutTo(term, 30)}</Text>
            </Button>
          ))}
        </Box>
      </Box>
    )
  }
  return (
    <Markdown
      key={key}
      text={text}
      pressableLinks={links}
      onLinkPress={link => {
        const term = termOf(link.href)
        return term ? act.openTerm(io, term) : Promise.resolve()
      }}
    />
  )
}

type Card = { summary: number; points: number[]; hasAsked: boolean; hasRelated: boolean; hasFacts: boolean; gaps: number }

const pointsOf = (node: ConceptNode): string[] =>
  node.open.length ? node.open : node.isUnclear ? ['You marked this one unclear.'] : []
const summaryOf = (node: ConceptNode): string => node.summary || 'No summary yet: it is written after the first answer.'

/** What of a concept fits in `rows` rows under its title, what matters most first. */
export function planCard(node: ConceptNode, rows: number, room: number): Card {
  let left = rows - 1
  const take = (wanted: number) => {
    const got = Math.max(0, Math.min(wanted, left))
    left -= got
    return got
  }
  const all = rowsOf(summaryOf(node), room)
  const full = pointsOf(node).map(point => Math.min(3, rowsOf(point, room - 2)))
  const summary = take(Math.min(all, 3))
  const points = full.map(() => take(1)).filter(got => got > 0)
  const hasFacts = take(1) > 0
  const hasRelated = node.related.length > 0 && take(1) > 0
  const hasAsked = node.lastQuestion !== '' && take(1) > 0
  return {
    summary: summary + take(all - summary),
    points: points.map((got, i) => got + take(full[i]! - got)),
    hasAsked,
    hasRelated,
    hasFacts,
    gaps: take((points.length ? 1 : 0) + (hasFacts ? 1 : 0)),
  }
}

export const rowsIn = (card: Card): number =>
  1 + card.summary + card.points.reduce((sum, one) => sum + one, 0) +
  [card.hasAsked, card.hasRelated, card.hasFacts].filter(Boolean).length + card.gaps

/** A concept's details. At rest, when no row is pointed at, what is related can be pressed. */
function details(io: Host, t: Table, value: Graph, node: ConceptNode, now: number, rows: number, room: number, isAtRest: boolean) {
  const { Box, Button, Text } = t
  const card = planCard(node, rows, room)
  const related = node.related.map(id => nodeOf(value, id)).filter(n => n !== undefined)
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Text bold wrap="truncate">{node.title}</Text>
      {card.summary > 0 && <Text maxLines={card.summary} dimColor={!node.summary}>{cutTo(summaryOf(node), card.summary * room)}</Text>}
      {card.gaps > 1 && <Text> </Text>}
      {card.points.map((lines, i) => (
        <Box>
          <Box width={2} flexShrink={0}><Text color="warning">{SIGN.unsure}</Text></Box>
          <Text maxLines={lines}>{pointsOf(node)[i]}</Text>
        </Box>
      ))}
      {card.gaps > 0 && <Text> </Text>}
      {card.hasRelated && related.length > 0 && (
        <Box height={1} overflow="hidden">
          <Text dimColor>Related  </Text>
          {isAtRest
            ? related.slice(0, 5).map(one => (
              <Box flexShrink={0} marginRight={2}>
                <Button key={`related-${one.id}`} plain onPress={() => act.openNode(io, one.id)}>
                  <Text color="suggestion">{cutTo(one.title, Math.min(30, room - 9))}</Text>
                </Button>
              </Box>
            ))
            : <Text wrap="truncate">{related.map(one => one.title).join('  ')}</Text>}
        </Box>
      )}
      {card.hasAsked && <Text dimColor wrap="truncate">Asked    {node.lastQuestion.replace(/\s+/g, ' ')}</Text>}
      {card.hasFacts && factLine(t, [
        ...nodeFacts(node, now).filter(fact => fact.sign !== SIGN.unsure),
        ...(node.visited ? [{ words: `opened ${ago(node.visited, now)}` }] : []),
      ], room)}
    </Box>
  )
}

// Each hidden card costs elements and letters, and one drawing holds only so many.
const MAX_ROWS = 200
const MAX_CARDS = 120
const MAX_LETTERS = 70_000

/** The concepts whose details can be shown by pointing at them: the first ones, as many as fit. */
function withCards(rows: readonly Row[]): ConceptNode[] {
  let left = MAX_LETTERS
  return rows.slice(0, MAX_CARDS).map(row => row.node).filter(node => {
    left -= 150 + node.summary.length + node.open.join('').length + node.lastQuestion.length
    return left > 0
  })
}

type Look = { now: number; isAnswering: (id: string) => boolean }

function treeRow(io: Host, t: Table, { node, guide, children, isCollapsed }: Row, room: number, { now, isAnswering }: Look) {
  const { Box, Button, Text } = t
  const isBusy = isAnswering(node.id)
  const isToReview = isDue(node, now)
  const [sign, color] = isBusy ? ['…', 'suggestion']
    : isUnsure(node) ? [SIGN.unsure, 'warning']
      : isToReview ? [SIGN.due, 'suggestion']
        : isRecalled(node) ? [SIGN.recalled, 'success']
          : [' ', 'subtle']
  const end = isBusy ? 'answering' : isToReview ? 'due' : isUnsure(node) ? 'unclear' : age(node.visited, now)
  // Far down a branch the title keeps some room, and the nearest lines are kept.
  const lines = guide.slice(-2 * Math.max(1, Math.floor((room - 26) / 2)))
  return (
    <Box key={`row-${node.id}`} hover={{ scope: node.id, backgroundColor: GROUND }}>
      <Text><Text color={color}>{sign} </Text><Text color="subtle">{children ? lines : lines ? `${lines}─` : ' '}</Text></Text>
      {children > 0 && (
        <Button
          key={`fold-${node.id}`}
          plain
          dimColor
          onPress={() =>
            act.go(io, held => ({
              collapsed: held.collapsed.includes(node.id)
                ? held.collapsed.filter(id => id !== node.id)
                : [...held.collapsed, node.id],
            }))
          }
        >
          {isCollapsed ? '▸' : '▾'}
        </Button>
      )}
      <Button key={`open-${node.id}`} plain onPress={() => act.openNode(io, node.id)}>
        <Box width={room - lines.length - 4}>
          <Text bold={!guide} wrap="truncate">{node.title}</Text>
          {isCollapsed && children > 0 && <Box flexShrink={0}><Text dimColor> +{children}</Text></Box>}
          <Box flexGrow={1} flexShrink={0} justifyContent="flex-end" paddingLeft={2}>
            {isBusy || isToReview ? <Text color="suggestion">{end}</Text> : <Text dimColor>{end}</Text>}
          </Box>
        </Box>
      </Button>
    </Box>
  )
}

/** Rows for the details, and whether they go right under the list. */
export function placeDetails(rows: number, list: number, wanted: number): { height: number; isUnder: boolean } {
  const fixed = rows >= 30 ? 9 : rows >= 22 ? 7 : rows >= 18 ? 4 : 0
  // One row of space between the two.
  const free = rows - list - 1
  if (list && free >= Math.max(4, Math.min(fixed, wanted))) return { height: Math.min(free, wanted), isUnder: true }
  return { height: fixed, isUnder: false }
}

// For so long a deleted concept can be put back from here.
const UNDO_MS = 10 * 60_000

/** What was just deleted, with the way back. */
function undoRow(io: Host, t: Table, size: Size, { title }: Deleted) {
  const { Box, Text } = t
  return (
    <Box flexShrink={0} columnGap={2} marginTop={size.isLow ? 0 : 1}>
      <Text dimColor>{cutTo(`Deleted ${title}`, size.columns - 9)}</Text>
      {main(t, 'undo', 'Undo', () => act.later(io, () => act.undo(io)))}
    </Box>
  )
}

async function drawGraph(io: Host, size: Size, t: Table) {
  const { Box, Text } = t
  const value = await io.state.graph.get()
  const { collapsed, deleted } = await io.state.ui.get()
  const answering = await io.state.live.get()
  const project = (await io.session.root()).split('/').at(-1) ?? ''
  const now = Date.now()
  const all = treeRows(value, collapsed)
  const rows = all.slice(0, MAX_ROWS)
  const last = latest(value)
  const facts = graphFacts(value, project, now)
  const look = { now, isAnswering: (id: string) => Object.hasOwn(answering, id) }
  const room = size.columns - 1

  // The header, the button, the field and the blank lines between them.
  const undoing = deleted && now - deleted.stamp < UNDO_MS ? deleted : null
  const taken = (size.isLow ? 3 : 8) + (undoing ? (size.isLow ? 1 : 2) : 0)
  const cards = withCards(rows)
  const wanted = Math.min(20, Math.max(0, ...[...cards, ...(last ? [last] : [])].map(n => rowsIn(planCard(n, 20, room - 2)))))
  const { height, isUnder } = placeDetails(size.rows - taken, rows.length, wanted)
  const atRest = isUnder && last ? Math.min(height, rowsIn(planCard(last, height, room - 2))) : height
  const card = last && height > 0 && (
    <Box flexShrink={0} height={height} width={room} marginTop={isUnder ? 1 : 0} overflow="hidden">
      <Box width={room} height={atRest} paddingX={1} overflow="hidden" backgroundColor={GROUND}>
        <Box flexDirection="column" width={room - 2}>{details(io, t, value, last, now, height, room - 2, true)}</Box>
      </Box>
      {cards.map(node => (
        <Box
          position="absolute"
          top={0}
          left={0}
          width={room}
          minHeight={atRest}
          paddingX={1}
          display="none"
          backgroundColor={GROUND}
          hover={{ scope: node.id, display: 'flex' }}
        >
          <Box flexDirection="column" width={room - 2}>{details(io, t, value, node, now, height, room - 2, false)}</Box>
        </Box>
      ))}
    </Box>
  )

  return (
    <Box flexDirection="column">
      {tabs(io, t, size, 'graph', dueNodes(value, now).length, facts)}
      <Box flexDirection="column" overflowY="scroll" paddingRight={1}>
        {rows.length === 0 && (
          <Box flexDirection="column" gap={size.isLow ? 0 : 1}>
            <Text bold>No concepts yet</Text>
            <Text>Highlight something in the chat and ask about it. It opens here, in a window of its own, and your chat stays as it was.</Text>
            <Text dimColor>Or type a term below to start with it. Terms in each answer lead further.</Text>
          </Box>
        )}
        {rows.map(row => treeRow(io, t, row, room, look))}
        {rows.length < all.length && (
          <Text dimColor>{`${all.length - rows.length} more are not shown. Fold a branch, or type a title below.`}</Text>
        )}
        {isUnder && card}
      </Box>
      {!isUnder && card}
      {undoing && undoRow(io, t, size, undoing)}
      {last && !size.isLow && actions(t, size, main(t, 'continue', `Continue with ${cutTo(last.title, room - 17)} ›`, () => act.openNode(io, last.id)))}
      {field(t, size, 'new', 'Open or add a concept', 'open', false, title => {
        act.later(io, () => act.openConcept(io, { title }))
      })}
    </Box>
  )
}

// One drawing holds 100,000 characters: show the newest that fit.
function recent(turns: readonly Turn[]): readonly Turn[] {
  let size = 0
  let from = turns.length
  while (from > 0 && size + turns[from - 1]!.text.length < 60_000) size += turns[--from]!.text.length
  return turns.slice(from)
}

/** Asks before a concept is deleted, in the place of what else there is to do. */
function sure(io: Host, t: Table, size: Size, value: Graph, node: ConceptNode) {
  const { Box, Text } = t
  return (
    <Box flexDirection="column" flexShrink={0} marginTop={size.isLow ? 0 : 1}>
      <Text bold>Delete {node.title}?</Text>
      <Text>{lossOf(value, node)}</Text>
      {actions(
        t,
        size,
        main(t, 'keep', 'Keep it', () => act.askRemoval(io, null)),
        side(t, 'delete', 'Delete', () => act.later(io, () => act.remove(io, node.id))),
      )}
    </Box>
  )
}

async function drawChat(io: Host, size: Size, t: Table) {
  const { Box, Text, Markdown, Progress } = t
  const { nodeId, stack, removing } = await io.state.ui.get()
  const value = await io.state.graph.get()
  const node = nodeOf(value, nodeId)
  if (!node) return drawGraph(io, size, t)
  const { id, turns } = await io.state.chat.get()
  const held = id === node.id ? turns : []
  const shown = recent(held)
  const now = (await io.state.live.get())[node.id]
  const hasLinks = await io.hasLinks()
  const isWaiting = !now && held.at(-1)?.role === 'user'
  const toGraph = () => act.go(io, () => ({ view: 'graph', stack: [] }))
  const steps = [
    ...(stack.length ? [{ key: 'graph', title: 'Concepts', go: toGraph }] : []),
    ...ancestors(value, node.id).map(n => ({ key: `up-${n.id}`, title: n.title, go: () => act.openNode(io, n.id) })),
  ]
  const back = { key: 'back', title: stack.length ? 'Back' : 'Concepts', go: () => act.goBack(io) }

  return (
    <Box flexDirection="column">
      {trail(t, size, back, steps, node.title, nodeFacts(node, Date.now()))}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3} gap={1}>
        {node.quote !== '' && passage(t, node.quote, size.isLow ? 2 : 6)}
        {shown.length < held.length && <Text dimColor>Earlier messages are in .concepts/nodes/{node.id}.md</Text>}
        {shown.map((turn, i) => {
          if (turn.role === 'assistant') {
            return (
              <Box flexDirection="column">
                {turn.kind === 'dig' && <Text color="success">From the code</Text>}
                {terms(io, t, `turn-${held.length - shown.length + i}`, turn.text, hasLinks)}
              </Box>
            )
          }
          const { quote, rest } = splitQuote(turn.text)
          return mine(t, (
            <Box flexDirection="column">
              {quote !== '' && <Text italic dimColor maxLines={4}>{quote}</Text>}
              <Text>{rest}</Text>
            </Box>
          ))
        })}
        {now && now.text !== '' && <Markdown text={markTerms(now.text)} />}
        {now && (
          <Progress
            color="suggestion"
            label={now.kind === 'dig' ? 'Reading the code. This can take a few minutes.' : now.text ? 'Writing' : 'Thinking'}
          />
        )}
        {!now && !held.length && <Text dimColor>Nothing asked here yet. Ask below, or have the project's code read for it.</Text>}
      </Box>
      {removing === node.id ? sure(io, t, size, value, node) : actions(
        t,
        size,
        now?.kind === 'chat' && main(t, 'stop', 'Stop', () => act.stop(node.id)),
        isWaiting && main(t, 'retry', 'Answer again', () => act.later(io, () => act.retry(io, node.id))),
        !now && side(t, 'dig', 'Dig into code', () => act.later(io, () => act.digInto(io, node.id))),
        side(t, 'unclear', node.isUnclear ? 'Clear now' : 'Still unclear', () => act.toggleUnclear(io, node.id)),
        !now && held.length > 0 && side(t, 'docs', 'Docs', () => act.later(io, () => act.draftDocs(io, node.id))),
        side(t, 'main', 'To main chat', () => act.toMain(io, node.id)),
        // At the far end, or in a row of its own.
        <Box flexGrow={1} justifyContent="flex-end">{side(t, 'remove', 'Delete', () => act.askRemoval(io, node.id))}</Box>,
      )}
      {field(t, size, 'ask', `Ask about ${node.title}`, 'ask', true, text => {
        act.later(io, () => act.send(io, node.id, text))
      })}
    </Box>
  )
}

const GRADES: { grade: Grade; word: string; sign: string; color: string }[] = [
  { grade: 'got', word: 'Got it', sign: SIGN.recalled, color: 'success' },
  { grade: 'partly', word: 'Partly', sign: '~', color: 'warning' },
  { grade: 'missed', word: 'Missed it', sign: '✗', color: 'error' },
]

/** How far through the ones that were due, as steps and in words. */
function far(t: Table, done: number, left: number, room: number) {
  const { Text } = t
  const all = done + left
  const words = `${done + 1} of ${all}`
  const isDrawn = all <= 12 && all * 3 + words.length + 1 <= room
  return (
    <Text wrap="truncate">
      {isDrawn && <Text color="suggestion">{'━━ '.repeat(done + 1)}</Text>}
      {isDrawn && <Text color="subtle">{'━━ '.repeat(left - 1)}</Text>}
      <Text dimColor>{words}</Text>
    </Text>
  )
}

function reviewEnd(io: Host, t: Table, value: Graph, done: number, now: number) {
  const { Box, Button, Text } = t
  const next = nextReview(value, now)
  const unsure = Object.values(value.nodes).filter(isUnsure).sort((a, b) => b.visited - a.visited).slice(0, 4)
  return (
    <Box flexDirection="column" gap={1}>
      {done > 0
        ? <Text bold><Text color="success">{SIGN.recalled}</Text> That was the last one. {done === 1 ? '1 concept' : `${done} concepts`} reviewed.</Text>
        : <Text bold>Nothing to review right now</Text>}
      {next
        ? <Text>Next is {next.title}, {ahead(next.review!.due, now)}.</Text>
        : <Text>A concept comes up for review a day after its first answer. Each time you recall it, it stays away longer: up to 35 days.</Text>}
      {unsure.length > 0 && (
        <Box flexDirection="column">
          <Text dimColor>Worth another look until then</Text>
          {unsure.map(node => (
            <Box>
              <Text color="warning">{SIGN.unsure} </Text>
              <Button key={`again-${node.id}`} plain onPress={() => act.openNode(io, node.id)}>
                <Text wrap="truncate">{cutTo(node.title, 60)}</Text>
              </Button>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  )
}

async function drawReview(io: Host, size: Size, t: Table) {
  const { Box, Text, Button, Progress } = t
  const { now } = await io.state.review.get()
  const { reviewed } = await io.state.ui.get()
  const value = await io.state.graph.get()
  const node = nodeOf(value, now?.id)
  const time = Date.now()
  const left = dueNodes(value, time).length
  const head = tabs(io, t, size, 'review', left, [])
  if (!now || !node) return <Box flexDirection="column">{head}{reviewEnd(io, t, value, reviewed, time)}</Box>
  const isGraded = now.feedback !== ''
  const isAsking = !isGraded && now.question !== '' && !now.isBusy
  const given = GRADES.find(one => one.grade === now.grade)
  const back = (grade: Grade) => Math.round((schedule(node.review?.level ?? 0, grade, time).due - time) / DAY)
  const grades = (
    <Box columnGap={2} flexWrap="wrap" flexShrink={0}>
      {GRADES.map(({ grade, word }) => {
        const words = `${word} · ${back(grade)}d`
        const settle = () => act.later(io, () => act.settleReview(io, grade))
        return now.grade === grade
          ? main(t, `grade-${grade}`, words, settle)
          : <Button key={`grade-${grade}`} plain onPress={settle}>{words}</Button>
      })}
    </Box>
  )
  return (
    <Box flexDirection="column">
      {head}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3} gap={size.isLow ? 0 : 1}>
        {far(t, reviewed, Math.max(1, left), size.columns - 3)}
        <Box flexDirection="column">
          <Text dimColor wrap="truncate">{node.title}</Text>
          {now.question ? <Text bold>{now.question}</Text> : <Progress color="suggestion" label="Writing a question" />}
        </Box>
        {now.answer !== '' && mine(t, <Text>{now.answer}</Text>)}
        {now.answer !== '' && now.isBusy && <Progress color="suggestion" label="Checking your answer" />}
        {isGraded && (
          <Box>
            {given && <Box width={2} flexShrink={0}><Text bold color={given.color}>{given.sign}</Text></Box>}
            <Text>{now.feedback}</Text>
          </Box>
        )}
        {isGraded && !size.isLow && (
          <Box flexDirection="column">
            <Text dimColor>{now.grade ? 'Take this grade, or give another. It says when the concept comes back.' : 'How did it go? The grade says when the concept comes back.'}</Text>
            {grades}
          </Box>
        )}
      </Box>
      {isGraded && size.isLow && grades}
      {actions(
        t,
        size,
        isAsking && side(t, 'forgot', 'I forgot', () => act.later(io, () => act.settleReview(io, 'missed'))),
        side(t, 'reread', 'Open the chat', () => act.openNode(io, node.id)),
      )}
      {isAsking && field(t, size, 'recall', 'Answer from memory', 'check', true, text => {
        act.later(io, () => act.answerReview(io, text))
      })}
    </Box>
  )
}

async function drawBrief(io: Host, size: Size, t: Table) {
  const { Box, Text, Progress } = t
  const held = await io.state.brief.get()
  const write = () => act.later(io, () => act.makeBrief(io))
  const due = dueNodes(await io.state.graph.get(), Date.now()).length
  return (
    <Box flexDirection="column">
      {tabs(io, t, size, 'brief', due, held.note ? [{ words: held.note }] : [])}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3} gap={1}>
        {held.text !== '' && terms(io, t, 'brief-text', held.text.slice(0, 60_000), await io.hasLinks())}
        {held.isBusy && <Progress color="suggestion" label={held.text ? 'Writing' : 'Going through the session and your concepts'} />}
        {!held.text && !held.isBusy && (
          <Box flexDirection="column" gap={size.isLow ? 0 : 1}>
            <Text bold>A brief to present the project from</Text>
            <Text>A talk-through of what was built and why, the concepts to explain in teaching order, questions people may ask, and what you should still look at. It is written from this session and your concepts.</Text>
            {!size.isLow && <Box>{main(t, 'write', 'Write the brief', write)}</Box>}
          </Box>
        )}
      </Box>
      {held.text !== '' && !held.isBusy && actions(t, size, side(t, 'write', 'Write it again', write))}
      {held.text === '' && !held.isBusy && size.isLow && actions(t, size, main(t, 'write', 'Write the brief', write))}
    </Box>
  )
}

async function drawDocs(io: Host, size: Size, t: Table) {
  const { Box, Text, Markdown, Progress } = t
  const held = await io.state.docs.get()
  const node = nodeOf(await io.state.graph.get(), held.nodeId)
  const isReady = held.text !== '' && !held.isBusy
  const canSend = isReady && io.notesSession !== '' && !held.note.startsWith('Sent')
  const save = () => act.saveDocs(io)
  const back = { key: 'cancel', title: node ? cutTo(node.title, Math.min(30, size.columns - 22)) : 'Chat', go: () => act.go(io, () => ({ view: 'chat' })) }
  return (
    <Box flexDirection="column">
      {trail(t, size, back, [], 'Draft of a note', [])}
      {!held.isBusy && (
        <Box flexShrink={0} marginBottom={size.isLow ? 0 : 1}>
          <Text dimColor={!held.note}>{held.note || (io.notesSession
            ? 'Check it for anything private. Nothing is sent until you press Send.'
            : 'Check it, then save it. To send drafts to another session, set Notes session in /config.')}</Text>
        </Box>
      )}
      <Box flexDirection="column" overflowY="scroll" paddingRight={3} gap={1}>
        {held.text !== '' && <Markdown text={held.text.slice(0, 60_000)} />}
        {held.isBusy && <Progress color="suggestion" label="Working on the draft" />}
      </Box>
      {isReady && actions(
        t,
        size,
        canSend && main(t, 'send', `Send to ${cutTo(io.notesSession, 24)}`, () => act.sendDocs(io)),
        canSend || held.note ? side(t, 'save', 'Save here', save) : main(t, 'save', 'Save here', save),
      )}
    </Box>
  )
}
