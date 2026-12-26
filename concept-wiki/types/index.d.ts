export type Grade = 'got' | 'partly' | 'missed'

export type ConceptNode = {
  id: string
  title: string
  aliases: string[]
  parent: string | null
  related: string[]
  summary: string
  open: string[]
  isUnclear: boolean
  created: number
  visited: number
  questions: number
  lastQuestion: string
  quote: string
  session: string
  review: { level: number; due: number } | null
}

/** What led to a concept: those under it, and those it was related to. */
export type Links = { children: string[]; relatedBy: string[] }

/** A deleted concept. Its note in the trash is named after `id` and `stamp`. */
export type Deleted = { id: string; title: string; stamp: number }

export type Graph = { version: 1; nodes: Record<string, ConceptNode> }

export type Turn = {
  role: 'user' | 'assistant'
  kind: 'chat' | 'dig'
  at: string
  text: string
}

/** `code` is the map's sign-in link as a QR code. */
export type View = 'graph' | 'chat' | 'review' | 'brief' | 'docs' | 'map' | 'code'

export type Ui = {
  view: View
  nodeId: string | null
  stack: string[]
  collapsed: string[]
  isMuted: boolean
  /** How many concepts this run of the review is past. */
  reviewed: number
  /** What is folded out in the map's view. */
  opened: string[]
  /** The concept that is about to be deleted, once the person says so. */
  removing: string | null
  /** The one deleted last, which can be put back. */
  deleted: Deleted | null
}

export type Live = Record<string, { text: string; kind: 'chat' | 'dig' }>

export type Review = {
  id: string
  question: string
  answer: string
  feedback: string
  grade: Grade | null
  isBusy: boolean
}

export type Doc = { nodeId: string | null; text: string; isBusy: boolean; note: string }

export type MapInfo = {
  /** `waiting`: this session is on no page yet, and `note` says why. */
  state: 'off' | 'starting' | 'waiting' | 'up'
  /** The name of the machine the page is on. */
  machine: string
  local: string
  /** Its address on the tailnet; empty when no route leads to it. */
  tailnet: string
  /**
   * The route there is: `none` when one can be made with `serve`, `public` when it is open
   * to the internet, `off` with no tailnet here, `unknown` from an older version.
   */
  tailscale: 'on' | 'none' | 'public' | 'off' | 'unknown'
  serve: string
  /** Its address on a computer that SSH forwards a port of, and whether requests came from one, last at `seen`. */
  remote: string
  far: 'now' | 'before' | 'never' | 'unknown'
  seen: number
  /** Forwards that port for now, and `config` does in ~/.ssh/config. */
  ssh: string
  config: string
  /** Why SSH has to go to the port; empty when it goes to a socket. */
  sshNote: string
  /** Its address in the tailnet of such a computer, which hands it on once `relayServe` is run there. */
  relay: string
  relayUse: 'now' | 'before' | 'never'
  /** Whether that name is the person's own: the key came with it, or they said so. Else it gets no key. */
  isRelayMine: boolean
  relayServe: string
  /** Signs a browser in. For the pane alone: never in a reply or a log. */
  key: string
  note: string
  /** Whether the map's service serves the page; `other` when it is of another version. */
  service: 'off' | 'on' | 'other'
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    'concept-wiki': {
      ui: Shaped<Ui>
      graph: Shaped<Graph>
      chat: Shaped<{ id: string; turns: Turn[] }>
      live: Shaped<Live>
      review: Shaped<{ now: Review | null }>
      brief: Shaped<Doc>
      docs: Shaped<Doc>
      map: Shaped<MapInfo>
    }
  }
}
