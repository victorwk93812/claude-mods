import type { Elements, RenderInput } from 'claude-code'

import type { MapInfo } from '../types'
import type { Host } from './host'
import * as act from './actions'
import { ago } from './graph'
import { linesOf, qrOf } from './qr'
import { phoneAddress, waysOf } from './ways'
import type { Way } from './ways'

type Table = Elements['terminal']

const signIn = (address: string, at: MapInfo) => `${address}#key=${at.key}`

// Whatever is to be copied starts at the pane's edge, so that it can be selected whole.
function copier(io: Host, t: Table) {
  const { Button } = t
  return (key: string, label: string, text: string) => (
    <Button
      key={key}
      onPress={async press => {
        const { isCopied } = await io.ui.copy({ text, surface: press.surface })
        if (!isCopied) await io.ui.toast("Concepts: that couldn't be copied. Select it instead.")
      }}
    >
      {label}
    </Button>
  )
}

export async function drawMap(io: Host, e: RenderInput<'Pane'>, t: Table) {
  const { Box, Text, Button } = t
  const held = await io.state.map.get()
  const { view } = await io.state.ui.get()
  if (view === 'code' && held.state === 'up' && phoneAddress(held)) return drawCode(io, e, t, held)
  const isEmpty = !Object.keys((await io.state.graph.get()).nodes).length
  const isOverSsh = await io.isOverSsh()
  return (
    <Box flexDirection="column" gap={1}>
      <Box gap={1}>
        <Button key="graph" onPress={() => act.go(io, () => ({ view: 'graph' }))}>‹ Graph</Button>
        {held.state === 'off' && (
          <Button key="again" onPress={() => act.later(io, () => act.showMap(io))}>Start the map</Button>
        )}
        {held.state === 'waiting' && (
          <Button key="claim" onPress={() => act.later(io, () => act.showMap(io))}>Try now</Button>
        )}
      </Box>
      {held.error !== '' && <Text color="error">The map isn't running: {held.error}</Text>}
      {held.state === 'starting' && <Text dimColor>Starting…</Text>}
      {held.state === 'waiting' && <Text color="warning">{held.note || 'This project is not on the page yet.'}</Text>}
      {held.state === 'up' && (
        <Box flexDirection="column" gap={1}>
          {held.note !== '' && <Text color="warning">{held.note}</Text>}
          <Box flexDirection="column">
            <Text>This project is online on <Text bold>{held.machine}</Text>.</Text>
            <Text dimColor>The page lists the projects on this machine only. Other machines have pages of their own.</Text>
            {isEmpty && <Text>Make its first concept with New concept there, or here with /concepts and a term: from then on it stays listed.</Text>}
          </Box>
          {waysOf(held, isOverSsh).map(({ way, address }) => drawWay(io, t, held, way, address, isOverSsh))}
          <Box flexDirection="column">
            <Text>Each browser needs the sign-in link once at each address. Then bookmark the address.</Text>
            <Text dimColor>If copying fails, put this at the end of an address:</Text>
            <Text>{`#key=${held.key}`}</Text>
            <Text dimColor>
              Keep it to yourself: whoever has it and reaches the address can read your concepts and ask on your usage. /concepts map reset signs every browser out.
            </Text>
          </Box>
          {held.service === 'off' && <Text dimColor>The page goes when your last session with a map ends. /concepts map service says how to keep it up.</Text>}
          {held.service === 'on' && <Text dimColor>The map's service is running, so the page stays up when no session is open.</Text>}
          {held.service === 'other' && <Text color="warning">The map's service is running, but in another version than this session. /concepts map service gives the command to run again.</Text>}
        </Box>
      )}
    </Box>
  )
}

const TITLES: Record<Way, string> = {
  local: 'A browser on this machine',
  ssh: 'Your own computer, over SSH',
  tailnet: 'Any device in your tailnet, a phone too',
  relay: 'Through your own computer to your tailnet, a phone too',
}

/** How a way stands, in words, and whether something about it needs a look. */
function stateOf(at: MapInfo, way: Way): { words: string; isOdd?: boolean } {
  if (way === 'ssh') {
    if (at.sshNote) return { words: 'only by the port', isOdd: true }
    return { words: { now: 'working now', before: `set up, last used ${ago(at.seen, Date.now())}`, never: 'not seen yet', unknown: "can't tell" }[at.far] }
  }
  if (way === 'tailnet') {
    const words = { on: 'ready', none: 'no route yet', public: 'open to the internet, so ignored', off: 'no tailnet here', unknown: "can't tell" }
    return { words: words[at.tailscale], isOdd: at.tailscale === 'public' }
  }
  if (way === 'relay') {
    if (at.relay && !at.isRelayMine) return { words: 'check the name', isOdd: true }
    return { words: { now: 'working now', before: 'set up', never: 'not seen yet' }[at.relayUse] }
  }
  return { words: 'ready' }
}

function drawWay(io: Host, t: Table, at: MapInfo, way: Way, address: string, isOverSsh: boolean) {
  const { Box, Text } = t
  const { words, isOdd } = stateOf(at, way)
  const sign = isOdd ? '!' : address ? '✓' : '○'
  const color = isOdd ? 'warning' : address ? 'success' : 'inactive'
  return (
    <Box key={`way-${way}`} flexDirection="column">
      <Text>
        <Text color={color}>{sign} </Text>
        <Text bold>{TITLES[way]}</Text>
        <Text color={color}>: {words}</Text>
      </Text>
      {address && <Text>{address}</Text>}
      {way === 'relay' && address && !at.isRelayMine ? drawClaim(io, t, address) : address ? drawLinks(io, t, at, way, address) : drawSetup(io, t, at, way, isOverSsh)}
      {way === 'relay' && address && at.isRelayMine && <Text dimColor>It works while that computer is on and connected to {at.machine}.</Text>}
    </Box>
  )
}

function drawLinks(io: Host, t: Table, at: MapInfo, way: Way, address: string) {
  const { Box, Button } = t
  return (
    <Box gap={1} flexWrap="wrap">
      {copier(io, t)(`link-${way}`, 'Copy sign-in link', signIn(address, at))}
      {(way === 'tailnet' || way === 'relay') && address === phoneAddress(at) && (
        <Button key="code" onPress={() => act.go(io, () => ({ view: 'code' }))}>Show QR code</Button>
      )}
    </Box>
  )
}

/** For a name that came without the key: anybody who reaches that computer could have sent it. */
function drawClaim(io: Host, t: Table, address: string) {
  const { Box, Text, Button } = t
  return (
    <Box flexDirection="column">
      <Text>Check that this is your own computer. A device came in by this name without the key, and the sign-in link would give the key to whoever has the name.</Text>
      <Box><Button key="mine" onPress={() => act.trustRelay(io, address)}>It's my computer</Button></Box>
    </Box>
  )
}

/** What there is to do for a way that doesn't work yet. */
function drawSetup(io: Host, t: Table, at: MapInfo, way: Way, isOverSsh: boolean) {
  const { Box, Text, Button } = t
  const copy = copier(io, t)
  const isUnknown = way === 'ssh' ? at.far === 'unknown' && !at.sshNote : way === 'tailnet' && at.tailscale === 'unknown'
  const older = isUnknown && <Text dimColor>An older version serves the page, and doesn't say.</Text>
  if (way === 'ssh') {
    const lines = at.config && (
      <Box flexDirection="column">
        <Text bold>{at.config}</Text>
        <Box>{copy('copy-config', 'Copy lines', at.config)}</Box>
      </Box>
    )
    if (!isOverSsh && lines) {
      return (
        <Box flexDirection="column">
          {older}
          <Text dimColor>Only if you connect to this machine over SSH. Then put these lines in ~/.ssh/config on the computer you connect from, and connect again:</Text>
          {lines}
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {older}
        {at.sshNote && <Text color="warning">{at.sshNote}</Text>}
        {lines && <Text>To keep it, put these lines in ~/.ssh/config on your own computer, and connect again:</Text>}
        {lines}
        <Text>{lines ? 'Or for now, run this on your own computer:' : 'Run this on your own computer:'}</Text>
        <Text bold>{at.ssh}</Text>
        <Box>{copy('copy-ssh', 'Copy command', at.ssh)}</Box>
        <Text>Then open this there:</Text>
        <Text bold>{at.remote}</Text>
        <Box>{copy('link-ssh', 'Copy sign-in link', signIn(at.remote, at))}</Box>
        <Text dimColor>
          The connection must end on {at.machine}, where Claude Code runs. Write its name as you do after ssh. The port isn't 4747, as your own computer may have a map there. If another server has {/:(\d+)\/$/.exec(at.remote)?.[1] ?? 'this one'}, take the next free number, in the link too.
        </Text>
      </Box>
    )
  }
  if (way === 'relay') {
    return (
      <Box flexDirection="column">
        <Text>Run this once on your own computer, if that is in a tailnet:</Text>
        <Text bold>{at.relayServe}</Text>
        <Box>{copy('copy-relay', 'Copy command', at.relayServe)}</Box>
        <Text dimColor>It prints an address. Open that on the phone, and its sign-in link will be here.</Text>
      </Box>
    )
  }
  return (
    <Box flexDirection="column">
      {older}
      {at.tailscale === 'off' && <Text dimColor>Tailscale isn't running on {at.machine}. Use SSH instead.</Text>}
      {at.tailscale === 'public' && <Text color="warning">Its route has Funnel on, so anyone on the internet could reach the page. This closes it to all but your tailnet. Run it on {at.machine}:</Text>}
      {at.tailscale === 'none' && at.serve && <Text>Run this once on {at.machine}:</Text>}
      {at.serve && <Text bold>{at.serve}</Text>}
      {['none', 'public'].includes(at.tailscale) && (
        <Box gap={1} flexWrap="wrap">
          {at.serve && copy('copy-serve', 'Copy command', at.serve)}
          <Button key="recheck" onPress={() => act.later(io, () => act.showMap(io))}>Check again</Button>
        </Box>
      )}
      {at.serve && <Text dimColor>Not on a machine you share: another user could put a page of theirs at that port.</Text>}
      {['none', 'public'].includes(at.tailscale) && !at.serve && <Text dimColor>A route needs the map's own port, which is taken now.</Text>}
    </Box>
  )
}

/** The sign-in link for a phone. It is a view of its own, so that it is gone with the view. */
function drawCode(io: Host, e: RenderInput<'Pane'>, t: Table, at: MapInfo) {
  const { Box, Text, Button } = t
  const code = qrOf(signIn(phoneAddress(at), at))
  const lines = code ? linesOf(code) : []
  const needed = lines[0]?.length ?? 0
  const room = e.props.bodyColumns
  return (
    <Box flexDirection="column" gap={1}>
      <Box gap={1}>
        <Button key="graph" onPress={() => act.go(io, () => ({ view: 'graph' }))}>‹ Graph</Button>
        <Button key="hide" variant="primary" onPress={() => act.go(io, () => ({ view: 'map' }))}>Hide</Button>
      </Box>
      {!code && <Text>This address is too long for a code. Copy the sign-in link instead.</Text>}
      {needed > room && <Text>The code needs a pane {needed} columns wide, and this one has {room}. Make it wider, or copy the sign-in link instead.</Text>}
      {code && needed <= room && (
        <Box flexDirection="column">
          {lines.map(line => <Text color="#000000" backgroundColor="#ffffff" wrap="clip">{line}</Text>)}
        </Box>
      )}
      {code && needed <= room && (
        <Text>Scan it with a phone that is in your tailnet. It holds the key and signs in whoever scans it, so hide it when you're done.</Text>
      )}
    </Box>
  )
}
