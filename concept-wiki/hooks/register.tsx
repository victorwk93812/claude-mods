import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register } from 'claude-code'

import type { Doc } from '../types'
import type { Host } from './host'
import * as act from './actions'
import { NO_MAP, portOf } from './actions'
import { detect, looksConceptual, splitQuote } from './ask'
import { plainTerms } from './graph'
import { folder, loadGraph } from './store'
import { drawPane } from './views'

const NO_DOC: Doc = { nodeId: null, text: '', isBusy: false, note: '' }

const ui = atom(
  { plugin: 'concept-wiki', key: 'ui' } as const,
  { view: 'graph', nodeId: null, stack: [], collapsed: [], isMuted: false, reviewed: 0, opened: [], removing: null, deleted: null },
  { shape: 'ui-4' },
)
const graph = atom(
  { plugin: 'concept-wiki', key: 'graph' } as const,
  { version: 1, nodes: {} },
  { shape: 'graph-1' },
)
const chat = atom(
  { plugin: 'concept-wiki', key: 'chat' } as const,
  { id: '', turns: [] },
  { shape: 'chat-1' },
)
// Text still arriving, by concept id.
const live = atom({ plugin: 'concept-wiki', key: 'live' } as const, {}, { shape: 'live-1' })
const review = atom(
  { plugin: 'concept-wiki', key: 'review' } as const,
  { now: null },
  { shape: 'review-1' },
)
const brief = atom({ plugin: 'concept-wiki', key: 'brief' } as const, NO_DOC, { shape: 'brief-1' })
const docs = atom({ plugin: 'concept-wiki', key: 'docs' } as const, NO_DOC, { shape: 'docs-1' })
const map = atom(
  { plugin: 'concept-wiki', key: 'map' } as const,
  NO_MAP,
  { shape: 'map-6' },
)

const HELP = 'Use /concepts, /concepts <term>, /concepts this (what you highlighted), map, map trust <name>, map reset, map service, review or brief.'
// Where the person's own commands come from: this terminal, a phone, another app, or a place
// that the engine can't name. The others are plugins, other sessions, and what they relay.
const OWN = ['composer', 'bridge', 'sdk', 'unclassified']

const LINKING = ['iTerm.app', 'WezTerm', 'ghostty', 'vscode', 'Hyper', 'zed']
const flat = (text: string) => text.replace(/\s+/g, ' ')

/**
 * Binds the engine calls the other files make. Declared here, each spelled in
 * full, so the engine can read what this mod does off its source.
 */
function hostOf($: EngineInterface, settings: Pick<Host, 'notesSession' | 'mapPort' | 'isMapAuto'>): Host {
  return {
    root: $.plugin.root,
    ...settings,
    isOverSsh: async () => ((await $.env.get('SSH_CONNECTION')) ?? '') !== '',
    hasLinks: async () => {
      if ((await $.session.surface()) !== 'terminal') return true
      const forced = await $.env.get('FORCE_HYPERLINK')
      if (forced !== undefined) return forced !== '0'
      return LINKING.includes((await $.env.get('TERM_PROGRAM')) ?? '')
    },
    ui: {
      toast: (text, options) => $.ui.toast(text, options),
      status: text => $.ui.status(text),
      open: pane => $.ui.open(pane),
      scroll: args => $.ui.scroll(args),
      focus: args => $.ui.focus(args),
      copy: args => $.ui.copy(args),
    },
    model: {
      complete: (request: Parameters<EngineInterface['model']['complete']>[0], options) =>
        $.model.complete(request, options),
      stream: (request: Parameters<EngineInterface['model']['stream']>[0], options) =>
        $.model.stream(request, options),
    },
    session: {
      root: () => $.session.root(),
      id: () => $.session.id(),
      model: () => $.session.model(),
      send: args => $.session.send(args),
    },
    fs: {
      read: (path: string) => $.fs.read(path),
      write: (path: string, data: string, options?: { ifVersion: number }) =>
        options ? $.fs.write(path, data, options) : $.fs.write(path, data),
      exists: path => $.fs.exists(path),
      stat: path => $.fs.stat(path),
      list: path => $.fs.list(path),
      copy: (from, to) => $.fs.copy(from, to),
      remove: (path: string, options?: { ifVersion: number }) =>
        options ? $.fs.remove(path, options) : $.fs.remove(path),
    } as Host['fs'],
    clock: {
      sleep: ms => $.clock.sleep(ms),
      after: (ms, fn) => $.clock.after(ms, fn),
    },
    process: {
      run: (argv, init) => $.process.run(argv, init),
      open: request => $.process.open(request),
      read: args => $.process.read(args),
      send: args => $.process.send(args),
    },
    prompt: { fill: input => $.prompt.fill(input) },
    state: {
      ui: { get: () => read($, ui), set: fn => update($, ui, fn) },
      graph: { get: () => read($, graph), set: fn => update($, graph, fn) },
      chat: { get: () => read($, chat), set: fn => update($, chat, fn) },
      live: { get: () => read($, live), set: fn => update($, live, fn) },
      review: { get: () => read($, review), set: fn => update($, review, fn) },
      brief: { get: () => read($, brief), set: fn => update($, brief, fn) },
      docs: { get: () => read($, docs), set: fn => update($, docs, fn) },
      map: { get: () => read($, map), set: fn => update($, map, fn) },
    },
  }
}

export const register: Register = (on, options) => {
  const notesSession = typeof options.notesSession === 'string' ? options.notesSession.trim() : ''
  // The last is known once the session has started.
  const settings = { notesSession, mapPort: portOf(options.mapPort), isMapAuto: false }

  on('session.start', async ($, e, next) => {
    settings.isMapAuto = options.mapWithSession === true && e.isInteractive && e.surface === 'terminal'
    const io = hostOf($, settings)
    await $.command.register({
      name: 'concepts',
      description: 'Open your concept graph, or one concept in its own window',
      argumentHint: '[term | this | map | review | brief]',
      immediate: true,
    })
    // Work a reload cut short is gone: nothing may still read as under way.
    await io.state.live.set(() => ({}))
    await io.state.review.set(held => (held.now?.isBusy ? { now: null } : held))
    await io.state.brief.set(held => ({ ...held, isBusy: false }))
    await io.state.docs.set(held => ({ ...held, isBusy: false }))
    await io.state.map.set(() => NO_MAP)
    await act.go(io, now => ({ opened: [], removing: null, deleted: null, view: ['map', 'code', 'review'].includes(now.view) ? 'graph' : now.view }))
    if (await $.fs.exists(await folder(io))) {
      await loadGraph(io)
      if (io.isMapAuto) await act.startMap(io, true)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'concepts' }, async ($, e) => {
    const io = hostOf($, settings)
    const args = e.args.trim()
    // Before anything else asks: the highlight goes once this command has run.
    const picked = args === 'this' ? (await $.ui.selection())?.text.trim() : undefined
    await loadGraph(io)
    if (args === 'help') return { text: HELP, isTextDisplayOnly: true }
    if (args === 'this' && !picked) {
      return { text: 'Nothing is highlighted. Select some text first, or use /concepts <term>.', isTextDisplayOnly: true }
    }
    await act.openPane(io)
    if (picked) {
      const found = picked.length <= 40 ? undefined : await detect(io, 'Explain this.', picked, true)
      const title = await act.openConcept(io, {
        title: found?.existing?.title ?? found?.title ?? picked.slice(0, 60),
        parent: found?.parent ?? null,
        quote: picked,
      })
      return { text: `Opened "${title}".`, isTextDisplayOnly: true }
    }
    if (args === 'map service') return { text: act.serviceHelp(io), isTextDisplayOnly: true }
    if (args === 'map reset') return { text: await act.resetMap(io), isTextDisplayOnly: true }
    const isPerson = OWN.includes(e.origin.kind)
    if (args === 'map') return { text: await act.tellMap(io, isPerson), isTextDisplayOnly: true }
    const trust = /^map trust(?:\s+(\S+))?$/.exec(args)
    if (trust) return { text: await act.trustNamed(io, trust[1] ?? '', isPerson), isTextDisplayOnly: true }
    if (args === 'review') act.later(io, () => act.startReview(io))
    else if (args === 'brief') await act.showBrief(io)
    else if (args) await act.openConcept(io, { title: args })
    else await act.go(io, () => ({ view: 'graph' }))

    return { text: args ? `Concepts: ${args}` : 'Concepts opened.', isTextDisplayOnly: true }
  })

  // Any failure here must let the prompt through as typed.
  on('prompt.submit', async ($, e, next) => {
    const io = hostOf($, settings)
    // The pane draws only in this terminal: a prompt from the web or phone stays in the main chat.
    if (e.origin.kind !== 'composer' || e.command || e.isMeta || e.attachments?.length) return next(e)
    if ((await io.state.ui.get()).isMuted) return next(e)
    const typed = splitQuote(e.text)
    const quote = typed.quote || ((await $.ui.selection())?.text.trim() ?? '')
    if (!looksConceptual(typed.rest, quote)) return next(e)
    const found = await detect(io, typed.rest, quote)
    if (!found) return next(e)

    const title = found.existing?.title ?? found.title
    const answer = await $.ui.ask(
      found.existing ? `Continue in your concept "${title}"?` : `Open "${title}" as a concept in its own window?`,
      { header: 'Concept', options: ['Open', 'Keep here', 'Stop suggesting'] },
    )
    if (answer === 'Stop suggesting') await act.go(io, () => ({ isMuted: true }))
    if (answer !== 'Open') return next(e)

    // Text quoted from the chat on screen belongs under that concept.
    const open = await io.state.chat.get()
    const isFromOpen = quote !== '' && open.turns.some(turn => flat(plainTerms(turn.text)).includes(flat(quote)))
    await act.openConcept(io, {
      title,
      parent: isFromOpen ? open.id : found.parent,
      quote,
      question: typed.rest,
    })
    // The box gets a dropped prompt back. This one was moved, not refused.
    $.clock.after(400, () => {
      void $.prompt
        .read()
        .then(box => (box.text.trim() === e.text.trim() ? $.prompt.fill({ text: '' }) : undefined))
        .catch(() => undefined)
    })
    const { isPlaced } = await act.openPane(io).catch(() => ({ isPlaced: false }))

    return {
      drop: `Moved to the concept "${title}". Your main chat is unchanged.${isPlaced ? '' : ' Use /concepts to see it.'}`,
    }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: 'concepts' }, ($, e) =>
    // Every element the views use is in each surface's table.
    drawPane(hostOf($, settings), e, $.ui.resolve(e) as Elements['terminal']))
}
