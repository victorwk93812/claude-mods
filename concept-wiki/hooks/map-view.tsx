import type { MapInfo } from '../types'
import type { Host } from './host'
import * as act from './actions'
import { ago, dueNodes } from './graph'
import { GROUND, actions, main, side, tabs, trail } from './parts'
import type { Drawn, Size, Table } from './parts'
import { linesOf, qrOf } from './qr'
import { isReached, phoneAddress, waysOf } from './ways'
import type { Way } from './ways'

/** What the parts of this view are drawn with. `opened` is what the person folded out. */
type Draw = { io: Host; t: Table; size: Size; at: MapInfo; isOverSsh: boolean; opened: readonly string[] }

const signIn = (address: string, at: MapInfo) => `${address}#key=${at.key}`

/** The button that folds a part out, and in again. What it shows has the key `out-…`. */
function fold({ io, t, opened }: Draw, part: string, words: string) {
  const { Button } = t
  return <Button key={`how-${part}`} plain dimColor onPress={() => act.fold(io, part)}>{opened.includes(part) ? '▾' : '▸'} {words}</Button>
}

/** A `side` button in line with the words of a `main` one, which has a space around them. */
const other: typeof main = (t, ...button) => <t.Box paddingX={1}>{side(t, ...button)}</t.Box>

/** A button of either look that copies `text`. */
const copy = ({ io, t, opened }: Draw, look: typeof main, key: string, words: string, text: string) =>
  look(t, key, words, async press => {
    const { isCopied } = await io.ui.copy({ text, surface: press.surface })
    if (isCopied) return
    // The address is there to select, and the key is folded away.
    if (text.includes('#key=') && !opened.includes('key')) await act.fold(io, 'key')
    await io.ui.toast("Concepts: that couldn't be copied. Select it instead.")
  })

/**
 * An address or a command, on a ground of its own with the buttons for it. The text starts
 * at the pane's edge, so that it can be selected whole.
 */
function block({ t }: Draw, text: string, ...buttons: Drawn[]) {
  const { Box, Text } = t
  return (
    <Box flexDirection="column" backgroundColor={GROUND}>
      <Text bold>{text}</Text>
      {buttons.some(Boolean) && <Box columnGap={1} flexWrap="wrap">{buttons}</Box>}
    </Box>
  )
}

export async function drawMap(io: Host, size: Size, t: Table) {
  const { Box, Text, Progress } = t
  const at = await io.state.map.get()
  const { view, opened } = await io.state.ui.get()
  const d: Draw = { io, t, size, at, opened, isOverSsh: await io.isOverSsh() }
  if (view === 'code' && at.state === 'up' && phoneAddress(at)) return drawCode(d)
  const graph = await io.state.graph.get()
  const show = () => act.later(io, () => act.showMap(io))
  return (
    <Box flexDirection="column">
      {tabs(io, t, size, 'map', dueNodes(graph, Date.now()).length, [])}
      <Box flexDirection="column" overflowY="scroll" paddingRight={1} gap={size.isLow ? 0 : 1}>
        {at.state === 'off' && (at.error
          ? <Text color="error">The map isn't running: {at.error}</Text>
          : <Text>The map isn't running. It shows your concepts in a browser.</Text>)}
        {at.state === 'off' && <Box>{main(t, 'again', 'Start the map', show)}</Box>}
        {at.state === 'starting' && <Progress color="suggestion" label="Starting the map" />}
        {at.state === 'waiting' && <Text color="warning">{at.note || 'This project is not on the page yet.'}</Text>}
        {at.state === 'waiting' && <Box>{main(t, 'claim', 'Try now', show)}</Box>}
        {at.state === 'up' && drawUp(d, Object.keys(graph.nodes).length === 0)}
      </Box>
    </Box>
  )
}

function drawUp(d: Draw, isEmpty: boolean) {
  const { t, at, size } = d
  const { Box, Text } = t
  const ways = waysOf(at, d.isOverSsh).map(way => ({ ...way, ...stateOf(at, way.way) }))
  // A way that isn't set up is one line, once another one leads here from elsewhere.
  const isFolded = (way: Shown) => isReached(at) && !way.address && !way.isOdd
  const rest = ways.filter(isFolded)
  return (
    <Box flexDirection="column" gap={size.isLow ? 0 : 1}>
      {at.note !== '' && <Text color="warning">{at.note}</Text>}
      <Box flexDirection="column">
        <Text>This project is online on <Text bold>{at.machine}</Text>.</Text>
        <Text dimColor>The page lists the projects on this machine only. Other machines have pages of their own.</Text>
        {isEmpty && <Text>Make its first concept with New concept there, or here with /concepts and a term: from then on it stays listed.</Text>}
      </Box>
      {ways.filter(way => !isFolded(way)).map(way => drawWay(d, way))}
      {rest.length > 0 && <Box flexDirection="column">{rest.map(way => drawFolded(d, way, way === rest.at(-1)))}</Box>}
      <Box flexDirection="column">
        <Text>Each browser needs the sign-in link once at each address. Then bookmark the address.</Text>
        <Text>Keep the link to yourself: whoever has it and reaches the address can read your concepts and ask on your usage. <Text dimColor>/concepts map reset signs every browser out.</Text></Text>
        <Box>{fold(d, 'key', 'If copying fails')}</Box>
        {d.opened.includes('key') && (
          <Box key="out-key" flexDirection="column">
            <Text>Put this at the end of an address:</Text>
            {block(d, `#key=${at.key}`)}
          </Box>
        )}
      </Box>
      {at.service === 'off' && <Text dimColor>The page goes when your last session with a map ends. /concepts map service says how to keep it up.</Text>}
      {at.service === 'on' && <Text dimColor>The map's service is running, so the page stays up when no session is open.</Text>}
      {at.service === 'other' && <Text color="warning">The map's service is running, but in another version than this session. /concepts map service gives the command to run again.</Text>}
    </Box>
  )
}

const TITLES: Record<Way, string> = {
  local: 'A browser on this machine',
  ssh: 'Your own computer, over SSH',
  tailnet: 'Any device in your tailnet, a phone too',
  relay: 'Through your own computer to your tailnet, a phone too',
}

type Shown = { way: Way; address: string; words: string; isOdd?: boolean }

const UNKNOWN = "can't tell"

/** How a way stands, in words, and whether something about it needs a look. */
function stateOf(at: MapInfo, way: Way): Pick<Shown, 'words' | 'isOdd'> {
  if (way === 'ssh') {
    if (at.sshNote) return { words: 'only by the port', isOdd: true }
    return { words: { now: 'working now', before: `set up, last used ${ago(at.seen, Date.now())}`, never: 'not seen yet', unknown: UNKNOWN }[at.far] }
  }
  if (way === 'tailnet') {
    const words = { on: 'ready', none: 'no route yet', public: 'open to the internet, so ignored', off: 'no tailnet here', unknown: UNKNOWN }
    return { words: words[at.tailscale], isOdd: at.tailscale === 'public' }
  }
  if (way === 'relay') {
    if (at.relay && !at.isRelayMine) return { words: 'check the name', isOdd: true }
    return { words: { now: 'working now', before: 'set up', never: 'not seen yet' }[at.relayUse] }
  }
  return { words: 'ready' }
}

function heading({ t }: Draw, { way, address, isOdd }: Shown, words: string, isFolded = false) {
  const { Text } = t
  const [sign, color] = isOdd ? ['!', 'warning'] : address ? ['✓', 'success'] : ['○', 'inactive']
  return (
    <Text>
      <Text color={color}>{sign} </Text>
      <Text bold={!isFolded}>{TITLES[way]}</Text>
      <Text color={color}>: {words}</Text>
    </Text>
  )
}

function drawWay(d: Draw, shown: Shown) {
  const { at } = d
  const { Box } = d.t
  const { way, address, words } = shown
  return (
    <Box key={`way-${way}`} flexDirection="column">
      {heading(d, shown, words)}
      {!address ? setUp(d, way) : way === 'relay' && !at.isRelayMine ? drawClaim(d, address) : drawLinks(d, way, address)}
    </Box>
  )
}

/** A way that nobody needs now, with what there is to do for it only when asked. */
function drawFolded(d: Draw, shown: Shown, isLast: boolean) {
  const { Box } = d.t
  const { way, words } = shown
  const isOpen = d.opened.includes(way)
  return (
    <Box key={`way-${way}`} flexDirection="column" marginBottom={isOpen && !isLast && !d.size.isLow ? 1 : 0}>
      <Box columnGap={2}>
        {heading(d, shown, words === UNKNOWN ? words : 'not set up', true)}
        <Box flexShrink={0}>{fold(d, way, 'How')}</Box>
      </Box>
      {isOpen && <Box key={`out-${way}`} flexDirection="column">{setUp(d, way)}</Box>}
    </Box>
  )
}

function drawLinks(d: Draw, way: Way, address: string) {
  const { io, t, at } = d
  const { Box, Text } = t
  const isForPhone = (way === 'tailnet' || way === 'relay') && address === phoneAddress(at)
  return (
    <Box flexDirection="column">
      {block(
        d,
        address,
        copy(d, main, `link-${way}`, 'Copy sign-in link', signIn(address, at)),
        isForPhone && other(t, 'code', 'Show QR code', () => act.go(io, () => ({ view: 'code' }))),
      )}
      {way === 'relay' && <Text dimColor>It works while that computer is on and connected to {at.machine}.</Text>}
    </Box>
  )
}

/** For a name that came without the key: anybody who reaches that computer could have sent it. */
function drawClaim(d: Draw, address: string) {
  const { Box, Text } = d.t
  return (
    <Box flexDirection="column">
      <Text>Check that this is your own computer. A device came in by this name without the key, and the sign-in link would give the key to whoever has the name.</Text>
      {block(d, address, main(d.t, 'mine', "It's my computer", () => act.trustRelay(d.io, address)))}
    </Box>
  )
}

/** What there is to do for a way that doesn't work yet. */
const setUp = (d: Draw, way: Way): Drawn[] =>
  way === 'ssh' ? setUpSsh(d) : way === 'tailnet' ? setUpTailnet(d) : way === 'relay' ? setUpRelay(d) : []

const older = ({ t: { Text } }: Draw) => <Text dimColor>An older version serves the page, and doesn't say.</Text>

function setUpSsh(d: Draw): Drawn[] {
  const { t, at, isOverSsh } = d
  const { Text } = t
  const port = /:(\d+)\/$/.exec(at.remote)?.[1] ?? 'this port'
  const isRare = !isOverSsh && at.config !== ''
  return [
    at.far === 'unknown' && !at.sshNote && older(d),
    at.sshNote !== '' && <Text color="warning">{at.sshNote}</Text>,
    at.config !== '' && (isRare
      ? <Text dimColor>Only if you connect to this machine over SSH. Then put these lines in ~/.ssh/config on the computer you connect from, and connect again:</Text>
      : <Text>To keep it, put these lines in ~/.ssh/config on your own computer, and connect again:</Text>),
    at.config !== '' && block(d, at.config, copy(d, main, 'copy-config', 'Copy lines', at.config)),
    ...(isRare ? [] : [
      <Text>{at.config ? 'Or for now, run this on your own computer:' : 'Run this on your own computer:'}</Text>,
      block(d, at.ssh, copy(d, at.config ? other : main, 'copy-ssh', 'Copy command', at.ssh)),
      <Text>Then open this there:</Text>,
      block(d, at.remote, copy(d, other, 'link-ssh', 'Copy sign-in link', signIn(at.remote, at))),
      <Text dimColor>The connection must end on {at.machine}, where Claude Code runs. Write its name as you do after ssh. If another server has {port}, take the next free number, in the link too; 4747 is for a map of your own computer.</Text>,
    ]),
  ]
}

function setUpRelay(d: Draw): Drawn[] {
  const { Text } = d.t
  return [
    <Text>Run this once on your own computer, if that is in a tailnet:</Text>,
    block(d, d.at.relayServe, copy(d, main, 'copy-relay', 'Copy command', d.at.relayServe)),
    <Text dimColor>It prints an address. Open that on the phone, and its sign-in link will be here.</Text>,
  ]
}

function setUpTailnet(d: Draw): Drawn[] {
  const { io, t, at } = d
  const { Text } = t
  const canCheck = at.tailscale === 'none' || at.tailscale === 'public'
  const check = canCheck && other(t, 'recheck', 'Check again', () => act.later(io, () => act.showMap(io)))
  return [
    at.tailscale === 'unknown' && older(d),
    at.tailscale === 'off' && <Text dimColor>Tailscale isn't running on {at.machine}. Use SSH instead.</Text>,
    at.tailscale === 'public' && <Text color="warning">Its route has Funnel on, so anyone on the internet could reach the page. This closes it to all but your tailnet.</Text>,
    canCheck && <Text>{at.serve ? `Run this once on ${at.machine}:` : "A route needs the map's own port, which is taken now."}</Text>,
    at.serve ? block(d, at.serve, copy(d, main, 'copy-serve', 'Copy command', at.serve), check) : check,
    at.serve !== '' && <Text dimColor>Not on a machine you share: another user could put a page of theirs at that port.</Text>,
  ]
}

/** The sign-in link for a phone. It is a view of its own, so that it is gone with the view. */
function drawCode({ io, t, size, at }: Draw) {
  const { Box, Text } = t
  const back = () => act.go(io, () => ({ view: 'map' }))
  const code = qrOf(signIn(phoneAddress(at), at))
  const lines = code ? linesOf(code) : []
  const wide = lines[0]?.length ?? 0
  const high = lines.length + 3
  const missing = !code ? 'This address is too long for a code. Copy the sign-in link instead.'
    : wide > size.columns ? `The code needs a pane ${wide} columns wide, and this one has ${size.columns}. Make the terminal wider, or copy the sign-in link instead.`
    : high > size.rows ? `The code needs a pane ${high} rows high, and this one has ${size.rows}. Make the terminal larger, or copy the sign-in link instead.`
    : ''
  return (
    <Box flexDirection="column">
      {trail(t, size, { key: 'map', title: 'Map', go: back }, [], 'Sign in a phone', [])}
      {missing
        ? <Text>{missing}</Text>
        : lines.map(line => <Text color="#000000" backgroundColor="#ffffff" wrap="clip">{line}</Text>)}
      {!missing && (
        <Box marginTop={1}>
          <Text>Scan it with a phone that is in your tailnet. It holds the key and signs in whoever scans it, so hide it when you're done.</Text>
        </Box>
      )}
      {actions(t, size, main(t, 'hide', 'Hide', back))}
    </Box>
  )
}
