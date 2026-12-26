import type { EngineInterface } from 'claude-code'

import type { Doc, Graph, Live, MapInfo, Review, Turn, Ui } from '../types'

export const PANE = 'concepts'

type Cell<T> = { get: () => Promise<T>; set: (change: (now: T) => T) => Promise<unknown> }

/**
 * The engine calls this mod makes, bound to one hook's `$` in register.tsx:
 * `$` itself may not leave the file that hooks the events.
 */
export type Host = {
  root: string
  /** The session drafts can be sent to, by name; empty when none is set. */
  notesSession: string
  /** The browser map's port; 0 when the setting holds none that can be used. */
  mapPort: number
  /** Whether this session puts its project online by itself, as the setting has it. */
  isMapAuto: boolean
  /** Whether this session's terminal is on another computer. */
  isOverSsh: () => Promise<boolean>
  /** Whether a link in Markdown shows as a link here, and not as its address. */
  hasLinks: () => Promise<boolean>
  ui: Pick<EngineInterface['ui'], 'toast' | 'status' | 'open' | 'scroll' | 'focus' | 'copy'>
  model: Pick<EngineInterface['model'], 'complete' | 'stream'>
  session: Pick<EngineInterface['session'], 'root' | 'id' | 'model' | 'send'>
  fs: Pick<EngineInterface['fs'], 'read' | 'write' | 'exists' | 'stat' | 'list' | 'copy' | 'remove'>
  clock: Pick<EngineInterface['clock'], 'sleep' | 'after'>
  process: Pick<EngineInterface['process'], 'run' | 'open' | 'read' | 'send'>
  prompt: Pick<EngineInterface['prompt'], 'fill'>
  state: {
    ui: Cell<Ui>
    graph: Cell<Graph>
    chat: Cell<{ id: string; turns: Turn[] }>
    live: Cell<Live>
    review: Cell<{ now: Review | null }>
    brief: Cell<Doc>
    docs: Cell<Doc>
    map: Cell<MapInfo>
  }
}
