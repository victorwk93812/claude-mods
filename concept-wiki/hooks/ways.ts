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

const NAMES: Record<Way, (machine: string) => string> = {
  local: machine => `In a browser on ${machine} itself`,
  ssh: () => 'On your own computer, over SSH',
  tailnet: () => 'On any device in your tailnet',
  relay: () => 'In your tailnet, through your own computer',
}

/** The name in an address, as a person types it: without what goes around it. */
export const nameIn = (address: string) => address.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '')

/** The computer that hands the page on, by name, while the person has yet to say that it is theirs. */
const claimed = (at: MapInfo) => (at.relay && !at.isRelayMine ? nameIn(at.relay) : '')

const claim = (name: string) =>
  `A device came in through ${name} and isn't signed in.\nOnly if that is your own computer, run this to get a link for it:\n/concepts map trust ${name}`

/** The addresses that the chat gives and, when none leads here from elsewhere yet, what the next step is for. */
function forChat(at: MapInfo, isOverSsh: boolean) {
  const known = waysOf(at, isOverSsh).filter(({ way, address }) => address && (way !== 'relay' || at.isRelayMine))
  const away = known.filter(({ way }) => way !== 'local')
  const setUp = away.length ? '' : claimed(at) ? 'relay' : at.serve && !isOverSsh ? 'tailnet' : 'ssh'
  return { ways: isOverSsh ? away : known, setUp }
}

/** Whether the chat gives an address at all, for a link to be made of. */
export function hasLinks(at: MapInfo, isOverSsh: boolean): boolean {
  const { ways, setUp } = forChat(at, isOverSsh)
  return ways.length > 0 || setUp === 'ssh'
}

/** A code for the links in the chat, or why there is none: the hub is too old, didn't answer, or it wasn't the person who asked. */
export type Pass = { code: string } | { without: 'old' | 'silent' | 'stranger' }

const linkOf = (address: string, pass?: Pass) => (pass && 'code' in pass ? `${address}#once=${pass.code}` : address)

/** What to know of the links above it. */
function aboutLinks(at: MapInfo, pass: Pass, count: number): string {
  if ('code' in pass) {
    return `${count > 1 ? 'Use one of these links: together they work once,' : 'This link works once,'} and for 10 minutes.\nIt signs in whoever opens it first.\nFor another, run /concepts map.`
  }
  if (pass.without === 'stranger') return 'For a link that signs a browser in, run /concepts map yourself.'
  if (pass.without === 'silent') return 'No sign-in link could be made just now. Run /concepts map again.'
  const why = at.service === 'off'
    ? "An older session serves the page, and can't make a sign-in link for the chat.\nRestart the sessions that you opened before the update."
    : "The map's service is of an older version, and can't make a sign-in link for the chat.\n/concepts map service gives the command that updates it."
  return `${why}\nUntil then, the link is in the Concepts pane.`
}

/**
 * What the pane has, in short and for a narrow chat: the addresses that work, or else the
 * one next step. The key is not in it, as the chat is kept elsewhere too. There is a `pass`
 * when `hasLinks` says so.
 */
export function inChat(at: MapInfo, isOverSsh: boolean, pass?: Pass): string {
  const { ways, setUp } = forChat(at, isOverSsh)
  const name = claimed(at)
  const count = ways.length + Number(setUp === 'ssh')
  return [
    at.note,
    `This project is online on ${at.machine}.\nThe page lists the projects on that machine only.`,
    ...ways.map(({ way, address }) => `${NAMES[way](at.machine)}:\n${linkOf(address, pass)}`),
    setUp === 'tailnet' && `For your other devices, run this once on ${at.machine}:\n${at.serve}`,
    setUp === 'ssh' && `From ${isOverSsh ? 'your own' : 'another'} computer, first run this there:\n${at.ssh}`,
    setUp === 'ssh' && `Then open this on it:\n${linkOf(at.remote, pass)}`,
    setUp === 'ssh' && at.sshNote,
    pass && aboutLinks(at, pass, count),
    name && claim(name),
    setUp === 'relay' && 'The other ways to the page are in the Concepts pane.',
  ].filter(Boolean).join('\n\n')
}

/** The answer to a name that is not the one seen now. */
export function notSeen(at: MapInfo): string {
  if (!at.relay) return 'No device has come in through another computer yet.\nFirst open the page on your phone, at the address that your own computer has for it. Then run /concepts map.'
  const name = claimed(at)
  return `That is not the name seen now.\n\n${name ? claim(name) : `${nameIn(at.relay)} counts as your own computer already. For its link, run /concepts map.`}`
}

/** The answer once the person has said that the computer at `address` is theirs. */
export const trustedInChat = (at: MapInfo, address: string, pass: Pass): string =>
  [
    `${nameIn(address)} counts as your own computer for as long as this session is open.`,
    `${NAMES.relay(at.machine)}:\n${linkOf(address, pass)}`,
    aboutLinks(at, pass, 1),
  ].join('\n\n')
