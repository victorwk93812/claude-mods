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

export type Graph = { version: 1; nodes: Record<string, ConceptNode> }

export type Turn = {
  role: 'user' | 'assistant'
  kind: 'chat' | 'dig'
  at: string
  text: string
}

export type View = 'graph' | 'chat' | 'review' | 'brief' | 'docs' | 'map'

export type Ui = {
  view: View
  nodeId: string | null
  stack: string[]
  collapsed: string[]
  isMuted: boolean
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
  local: string
  /** Its address on the tailnet; empty when no route leads to it. */
  tailnet: string
  /** Its address on a computer where `ssh` runs. */
  remote: string
  ssh: string
  /** Why SSH has to go to the port; empty when it goes to a socket. */
  sshNote: string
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
