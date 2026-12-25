import type { MapInfo } from '../types'

/** The ways to the map's page: a browser here, SSH, this machine's tailnet, or that of the person's own computer. */
export type Way = 'local' | 'ssh' | 'tailnet' | 'relay'

const isSetUp = (at: MapInfo) => at.far === 'now' || at.far === 'before'

/**
 * The ways worth showing, each with the address it leads to, or '' while it doesn't.
 * Those that work come first, and of these the likely one: a session reached over SSH
 * rarely has a browser of its own.
 */
export function waysOf(at: MapInfo, isOverSsh: boolean): { way: Way; address: string }[] {
  const ways: Record<Way, string> = {
    local: at.local,
    ssh: isSetUp(at) ? at.remote : '',
    tailnet: at.tailnet,
    relay: at.relay,
  }
  const order: Way[] = !isOverSsh ? ['local', 'tailnet', 'ssh', 'relay']
    : at.far === 'before' ? ['tailnet', 'ssh', 'relay', 'local']
    : ['ssh', 'tailnet', 'relay', 'local']
  const hasRelay = at.relay !== '' || (isSetUp(at) && !at.tailnet)
  return order
    // A machine in no tailnet has nothing to say of one, where another computer can stand in.
    .filter(way => (way === 'relay' ? hasRelay : way !== 'tailnet' || at.tailscale !== 'off' || !hasRelay))
    .map(way => ({ way, address: ways[way] }))
    .sort((a, b) => Number(b.address !== '') - Number(a.address !== ''))
}

/** Where a phone gets to, once its name is known to be the person's own; '' when nowhere. */
export const phoneAddress = (at: MapInfo) => at.tailnet || (at.isRelayMine ? at.relay : '')

/** Whether a way that leads here from elsewhere is known to work. */
export const isReached = (at: MapInfo) => isSetUp(at) || phoneAddress(at) !== ''

const NAMES: Record<Way, string> = {
  local: 'In a browser on this machine',
  ssh: 'On your own computer, over SSH',
  tailnet: 'On any device in your tailnet',
  relay: 'In your tailnet, through your own computer',
}

/** The same as the pane has, in short and without the key: the addresses that work, or else the one next step. */
export function inChat(at: MapInfo, isOverSsh: boolean): string {
  const known = waysOf(at, isOverSsh).filter(({ way, address }) => address && (way !== 'relay' || at.isRelayMine))
  const away = known.filter(({ way }) => way !== 'local')
  const bySsh = `From ${isOverSsh ? 'your own' : 'another'} computer, first run this there: ${at.ssh}\nThen open ${at.remote} on it.${at.sshNote && `\n${at.sshNote}`}`
  return [
    at.note,
    `This project is online on ${at.machine}. The page lists the projects on that machine only.`,
    ...(isOverSsh ? away : known).map(({ way, address }) => `${NAMES[way]}: ${address}`),
    away.length ? '' : at.serve && !isOverSsh ? `For your other devices, run this once on ${at.machine}: ${at.serve}` : bySsh,
    'The link that signs a browser in is in the Concepts pane.',
  ].filter(Boolean).join('\n')
}
