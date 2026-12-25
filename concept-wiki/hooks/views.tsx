import type { Elements, RenderInput } from 'claude-code'

import type { ConceptNode, Graph, Turn } from '../types'
import type { Host } from './host'
import * as act from './actions'
import { ago, ancestors, dueNodes, linkTerms, markTerms, nodeOf, termOf, treeRows } from './graph'

type PaneInput = RenderInput<'Pane'>
type Table = Elements['terminal']

const cut = (text: string, room: number) =>
  text.length > room ? `${text.slice(0, Math.max(1, room - 1))}…` : text

export async function drawPane(io: Host, e: PaneInput, t: Table) {
  const { view } = await io.state.ui.get()
  if (view === 'chat') return drawChat(io, e, t)
  if (view === 'review') return drawReview(io, t)
  if (view === 'brief') return drawBrief(io, t)
  if (view === 'docs') return drawDocs(io, t)
  if (view === 'map') return drawMap(io, t)
  return drawGraph(io, e, t)
}

function terms(io: Host, t: Table, key: string, markdown: string, hasLinks: boolean) {
  const { Box, Button, Markdown, Text } = t
  const { text, links } = linkTerms(markdown)
  if (!links.length) return <Markdown text={text} />
  if (!hasLinks) {
    return (
      <Box flexDirection="column" gap={1}>
        <Markdown text={markTerms(markdown)} />
        <Box columnGap={1} flexWrap="wrap">
          <Text dimColor>Go deeper:</Text>
          {links.slice(0, 12).map(termOf).filter(term => term !== undefined).map(term => (
            <Button key={`${key}-${term}`} onPress={() => act.openTerm(io, term)}>{cut(term, 40)}</Button>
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

function card(t: Table, value: Graph, node: ConceptNode, now: number) {
  const { Box, Text } = t
  const related = node.related.map(id => nodeOf(value, id)?.title).filter(Boolean).join(', ')
  const unsure = [node.isUnclear ? 'marked unclear' : '', ...node.open].filter(Boolean).join('; ')
  return (
    <Box flexDirection="column">
      <Text bold wrap="truncate">{node.title}</Text>
      <Text maxLines={4}>{node.summary || 'No summary yet.'}</Text>
      {node.lastQuestion && <Text dimColor wrap="truncate">Last asked: {node.lastQuestion}</Text>}
      {unsure && <Text color="warning" wrap="truncate">Unclear: {unsure}</Text>}
      {related && <Text dimColor wrap="truncate">Related: {related}</Text>}
      <Text dimColor>
        {`${node.questions} question${node.questions === 1 ? '' : 's'}, opened ${ago(node.visited, now)}`}
      </Text>
    </Box>
  )
}

async function drawGraph(io: Host, e: PaneInput, t: Table) {
  const { Box, Text, Button, Input } = t
  const value = await io.state.graph.get()
  const { collapsed } = await io.state.ui.get()
  const answering = await io.state.live.get()
  const now = Date.now()
  const due = new Set(dueNodes(value, now).map(n => n.id))
  // Each hidden card costs elements, and one drawing holds only so many.
  const rows = treeRows(value, collapsed).slice(0, 200)
  const isRoomy = e.props.scroll.bodyRows >= 20
  const room = e.props.bodyColumns
  const cards = rows.slice(0, 120)
  const first = rows[0]?.node

  return (
    <Box flexDirection="column">
      <Box gap={1}>
        <Button key="map" onPress={() => act.later(io, () => act.showMap(io))}>Map</Button>
        <Button key="review" onPress={() => act.startReview(io)}>{due.size ? `Review ${due.size}` : 'Review'}</Button>
        <Button key="brief" onPress={() => act.showBrief(io)}>Brief</Button>
      </Box>
      <Box flexDirection="column" overflowY="scroll" paddingRight={1}>
        {rows.length === 0 && (
          <Text dimColor>
            No concepts yet. Highlight something in the chat and ask about it, or type a term below.
          </Text>
        )}
        {rows.map(({ node, depth, children, isCollapsed }) => (
          <Box key={`row-${node.id}`} hover={{ scope: node.id, backgroundColor: 'userMessageBackground' }}>
            <Text>{'  '.repeat(Math.min(depth, 10))}</Text>
            {children ? (
              <Button
                key={`fold-${node.id}`}
                plain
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
            ) : (
              <Text dimColor>·</Text>
            )}
            <Text> </Text>
            <Button key={`open-${node.id}`} plain onPress={() => act.openNode(io, node.id)}>
              {cut(node.title, room - Math.min(depth, 10) * 2 - 18)}
            </Button>
            {isCollapsed && children > 0 && <Text dimColor> +{children}</Text>}
            {(node.isUnclear || node.open.length > 0) && <Text color="warning"> ?</Text>}
            {due.has(node.id) && <Text color="suggestion"> due</Text>}
            {node.related.length > 0 && <Text dimColor> ~{node.related.length}</Text>}
            {Object.hasOwn(answering, node.id) && <Text dimColor> …</Text>}
          </Box>
        ))}
      </Box>
      {isRoomy && first && (
        <Box borderStyle="round" borderDimColor flexDirection="column" paddingX={1} height={11}>
          <Box flexDirection="column" height={9} overflow="hidden">
            {card(t, value, first, now)}
            {cards.map(({ node }) => (
              <Box
                position="absolute"
                top={0}
                left={0}
                right={0}
                height={9}
                display="none"
                backgroundColor="userMessageBackground"
                hover={{ scope: node.id, display: 'flex' }}
              >
                {card(t, value, node, now)}
              </Box>
            ))}
          </Box>
        </Box>
      )}
      <Input
        key="new"
        placeholder="Open or add a concept"
        submitLabel="open"
        value=""
        onSubmit={title => {
          if (title.trim()) act.later(io, () => act.openConcept(io, { title: title.trim() }))
        }}
      />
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

async function drawChat(io: Host, e: PaneInput, t: Table) {
  const { Box, Text, Button, Input, Markdown } = t
  const { nodeId, stack } = await io.state.ui.get()
  const value = await io.state.graph.get()
  const node = nodeOf(value, nodeId)
  if (!node) return drawGraph(io, e, t)
  const { id, turns } = await io.state.chat.get()
  const mine = id === node.id ? turns : []
  const shown = recent(mine)
  const now = (await io.state.live.get())[node.id]
  const path = [...ancestors(value, node.id).map(n => n.title), node.title].join(' › ')
  const hasLinks = await io.hasLinks()
  const isWaiting = !now && mine.at(-1)?.role === 'user'

  return (
    <Box flexDirection="column">
      <Box gap={1}>
        <Button key="back" onPress={() => act.goBack(io)}>{stack.length ? '‹ Back' : '‹ Graph'}</Button>
        {stack.length > 0 && (
          <Button key="graph" onPress={() => act.go(io, () => ({ view: 'graph', stack: [] }))}>Graph</Button>
        )}
        <Text bold wrap="truncate-start">{cut(path, 200)}</Text>
      </Box>
      <Box flexDirection="column" overflowY="scroll" paddingRight={3} gap={1}>
        {node.quote && <Text dimColor italic maxLines={6}>“{node.quote}”</Text>}
        {shown.length < mine.length && <Text dimColor>Earlier messages are in .concepts/nodes/{node.id}.md</Text>}
        {shown.map((turn, i) =>
          turn.role === 'user' ? (
            <Box backgroundColor="userMessageBackground" paddingX={1}>
              <Text>{turn.text}</Text>
            </Box>
          ) : (
            <Box flexDirection="column">
              {turn.kind === 'dig' && <Text dimColor>From the code</Text>}
              {terms(io, t, `turn-${mine.length - shown.length + i}`, turn.text, hasLinks)}
            </Box>
          ),
        )}
        {now && (now.text ? <Markdown text={markTerms(now.text)} /> : (
          <Text dimColor>{now.kind === 'dig' ? 'Reading the code. This can take a few minutes.' : 'Thinking…'}</Text>
        ))}
      </Box>
      <Box gap={1} flexWrap="wrap">
        {now?.kind === 'chat' && <Button key="stop" onPress={() => act.stop(node.id)}>Stop</Button>}
        {isWaiting && (
          <Button key="retry" variant="primary" onPress={() => act.later(io, () => act.retry(io, node.id))}>Answer again</Button>
        )}
        {!now && <Button key="dig" onPress={() => act.later(io, () => act.digInto(io, node.id))}>Dig into code</Button>}
        <Button key="unclear" onPress={() => act.toggleUnclear(io, node.id)}>
          {node.isUnclear ? 'Clear now' : 'Still unclear'}
        </Button>
        <Button key="main" onPress={() => act.toMain(io, node.id)}>To main chat</Button>
        {!now && mine.length > 0 && (
          <Button key="docs" onPress={() => act.later(io, () => act.draftDocs(io, node.id))}>Docs</Button>
        )}
      </Box>
      <Input
        key="ask"
        autoFocus
        placeholder={`Ask about ${cut(node.title, 40)}`}
        submitLabel="ask"
        value=""
        onSubmit={text => {
          if (text.trim()) act.later(io, () => act.send(io, node.id, text.trim()))
        }}
      />
    </Box>
  )
}

const backToGraph = (io: Host, t: Table) => {
  const { Button } = t
  return <Button key="graph" onPress={() => act.go(io, () => ({ view: 'graph' }))}>‹ Graph</Button>
}

async function drawReview(io: Host, t: Table) {
  const { Box, Text, Button, Input } = t
  const { now } = await io.state.review.get()
  const value = await io.state.graph.get()
  const node = nodeOf(value, now?.id)
  const left = dueNodes(value, Date.now()).length
  if (!now || !node) {
    return (
      <Box flexDirection="column" gap={1}>
        <Box>{backToGraph(io, t)}</Box>
        <Text>Nothing to review right now.</Text>
      </Box>
    )
  }
  const isGraded = now.feedback !== ''
  return (
    <Box flexDirection="column" gap={1}>
      <Box gap={1}>
        {backToGraph(io, t)}
        <Text dimColor>{left} to review</Text>
      </Box>
      <Text bold>{node.title}</Text>
      <Text>{now.question || 'Writing a question…'}</Text>
      {now.answer && <Box backgroundColor="userMessageBackground" paddingX={1}><Text>{now.answer}</Text></Box>}
      {now.answer && now.isBusy && <Text dimColor>Checking…</Text>}
      {isGraded && <Text>{now.feedback}</Text>}
      {isGraded && (
        <Box gap={1}>
          {(['got', 'partly', 'missed'] as const).map(grade => (
            <Button
              key={`grade-${grade}`}
              variant={now.grade === grade ? 'primary' : 'secondary'}
              onPress={() => act.later(io, () => act.settleReview(io, grade))}
            >
              {grade === 'got' ? 'Got it' : grade === 'partly' ? 'Partly' : 'Missed it'}
            </Button>
          ))}
        </Box>
      )}
      <Box gap={1}>
        <Button key="reread" onPress={() => act.openNode(io, node.id)}>Open the chat</Button>
        {!isGraded && now.question && !now.isBusy && (
          <Button key="forgot" onPress={() => act.later(io, () => act.settleReview(io, 'missed'))}>I forgot</Button>
        )}
      </Box>
      {!isGraded && now.question && !now.isBusy && (
        <Input
          key="recall"
          autoFocus
          placeholder="Answer from memory"
          submitLabel="check"
          value=""
          onSubmit={text => act.later(io, () => act.answerReview(io, text))}
        />
      )}
    </Box>
  )
}

async function drawBrief(io: Host, t: Table) {
  const { Box, Text, Button } = t
  const held = await io.state.brief.get()
  return (
    <Box flexDirection="column">
      <Box gap={1}>
        {backToGraph(io, t)}
        {!held.isBusy && (
          <Button key="write" variant="primary" onPress={() => act.later(io, () => act.makeBrief(io))}>
            {held.text ? 'Write it again' : 'Write the brief'}
          </Button>
        )}
        <Text dimColor>{held.isBusy ? 'Writing…' : held.note}</Text>
      </Box>
      <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
        {held.text
          ? terms(io, t, 'brief-text', held.text.slice(0, 60_000), await io.hasLinks())
          : <Text dimColor>A talk-through of what was built and why, from this session and your concepts.</Text>}
      </Box>
    </Box>
  )
}

async function drawDocs(io: Host, t: Table) {
  const { Box, Text, Button, Markdown } = t
  const held = await io.state.docs.get()
  const isReady = held.text !== '' && !held.isBusy
  return (
    <Box flexDirection="column">
      <Box gap={1}>
        <Button key="cancel" onPress={() => act.go(io, () => ({ view: 'chat' }))}>‹ Chat</Button>
        {io.notesSession && isReady && !held.note.startsWith('Sent') && (
          <Button key="send" variant="primary" onPress={() => act.sendDocs(io)}>Send to {cut(io.notesSession, 30)}</Button>
        )}
        {isReady && <Button key="save" onPress={() => act.saveDocs(io)}>Save here</Button>}
      </Box>
      <Text dimColor>
        {held.isBusy ? 'Working…' : held.note || (io.notesSession
          ? 'Check it for anything private. Nothing is sent until you press Send.'
          : 'Check it, then save it. To send drafts to another session, set Notes session in /config.')}
      </Text>
      <Box flexDirection="column" overflowY="scroll" paddingRight={3}>
        {held.text && <Markdown text={held.text.slice(0, 60_000)} />}
      </Box>
    </Box>
  )
}

async function drawMap(io: Host, t: Table) {
  const { Box, Text, Button } = t
  const held = await io.state.map.get()
  const address = held.tailnet || held.local
  const link = `${address}#key=${held.key}`
  const isEmpty = !Object.keys((await io.state.graph.get()).nodes).length
  return (
    <Box flexDirection="column" gap={1}>
      <Box gap={1}>
        {backToGraph(io, t)}
        {held.state === 'off' && (
          <Button key="again" onPress={() => act.later(io, () => act.showMap(io))}>Start the map</Button>
        )}
        {held.state === 'waiting' && (
          <Button key="claim" onPress={() => act.later(io, () => act.showMap(io))}>Try now</Button>
        )}
      </Box>
      {held.error && <Text color="error">The map isn't running: {held.error}</Text>}
      {held.state === 'starting' && <Text dimColor>Starting…</Text>}
      {held.state === 'waiting' && <Text color="warning">{held.note || 'This project is not on the page yet.'}</Text>}
      {held.state === 'up' && (
        <Box flexDirection="column" gap={1}>
          {held.note && <Text color="warning">{held.note}</Text>}
          {isEmpty
            ? <Text>This project is online on the page that lists all your projects. Make its first concept with New concept there, or here with /concepts and a term: from then on it stays listed. Bookmark the page:</Text>
            : <Text>This project is online on the page that lists all your projects. Bookmark it:</Text>}
          <Text bold>{address}</Text>
          <Text>Open this link once in each browser, to sign it in:</Text>
          <Text bold>{link}</Text>
          <Box flexDirection="column">
            <Text>{held.tailnet ? 'Or reach it over SSH: run this on your own computer first.' : 'If this machine is remote, run this on your own computer first:'}</Text>
            <Text bold>{held.ssh}</Text>
            {held.sshNote && <Text color="warning">{held.sshNote}</Text>}
            {held.remote !== address && <Text>There, open this link instead of the one above:</Text>}
            {held.remote !== address && <Text bold>{`${held.remote}#key=${held.key}`}</Text>}
          </Box>
          <Box gap={1} flexWrap="wrap">
            <Button key="copy-link" onPress={p => io.ui.copy({ text: link, surface: p.surface })}>Copy sign-in link</Button>
            <Button key="copy-address" onPress={p => io.ui.copy({ text: address, surface: p.surface })}>Copy address</Button>
            <Button key="copy-ssh" onPress={p => io.ui.copy({ text: held.ssh, surface: p.surface })}>Copy SSH command</Button>
          </Box>
          {held.service === 'off' && <Text dimColor>The page goes when your last session with a map ends. /concepts map service says how to keep it up.</Text>}
          {held.service === 'on' && <Text dimColor>The map's service is running, so the page stays up when no session is open.</Text>}
          {held.service === 'other' && <Text color="warning">The map's service is running, but in another version than this session. /concepts map service gives the command to run again.</Text>}
          <Text dimColor>
            Keep the link to yourself: with it, anyone who reaches the address can read your concepts and ask on your usage. /concepts map reset signs every browser out.
          </Text>
        </Box>
      )}
    </Box>
  )
}
