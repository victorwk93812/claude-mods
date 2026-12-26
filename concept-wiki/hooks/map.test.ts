import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { linesOf, qrOf } from './qr'

const PANE = {
  plugin: 'concept-wiki',
  component: 'Pane',
  requestId: 'concepts',
  surface: 'terminal',
  props: {
    title: 'Concepts',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const
const DIR = '/p/.concepts'
const CODE = '0123456789abcdef'.repeat(2)
const start = { cwd: '/p', surface: 'terminal' as const, isInteractive: true }
const run = (args: string, kind = 'composer') =>
  ({ command: 'concepts', args, origin: { kind }, presentation: { isFullscreen: true, columns: 160 } }) as never

// Stands for the engine and for the map's server: `print` is a line from it,
// `told` the lines the mod wrote to it. Asked for a code that signs in once, it gives
// `once`, or nothing while that is undefined; `asked` counts how often.
function world(on: On, graph: Record<string, object> | null = { mutex: { id: 'mutex', title: 'Mutex', aliases: ['Lock'] } }, env = {}) {
  const files = new Map<string, string>()
  if (graph) files.set(`${DIR}/graph.json`, JSON.stringify({ version: 1, nodes: graph }))
  const w = { files, argv: [] as string[], ran: [] as string[][], told: [] as Record<string, unknown>[], toasts: [] as string[], copied: [] as string[], isCopyable: true, scrolls: 0, isBroken: false, answer: 'A lock.', once: CODE as string | undefined, asked: 0, hold: undefined as Promise<void> | undefined }
  const queue: unknown[] = []
  let wake = () => {}
  const clock = mock.clock(on)
  mock.env(on, { FORCE_HYPERLINK: '1', ...env })
  on('session.surface', () => ({ value: 'terminal' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/p' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'opus' }))
  on('command.register', () => ({ value: { command: 'concepts' } }))
  on('ui.toast', (_, e) => {
    w.toasts.push(String(e.text))
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.copy', (_, e) => {
    w.copied.push(e.text)
    return { value: w.isCopyable ? { isCopied: true } : { isCopied: false, reason: 'nowhere' } } as never
  })
  on('ui.scroll', () => {
    w.scrolls++
    return {}
  })
  on('fs.exists', (_, e) => ({ value: files.has(e.path) || [...files.keys()].some(p => p.startsWith(`${e.path}/`)) }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false, version: 1 } }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: { isSet: true, version: 1 } }
  })
  const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  on('model.complete', async () => {
    await w.hold
    return w.answer
      ? { value: { isAnswered: true, text: w.answer, usage } }
      : { value: { isAnswered: false, reason: 'over the limit', usage } } as never
  })
  on('process.run', (_, e) => {
    w.ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('process.open', (_, e) => {
    w.argv = [...e.argv]
    if (w.isBroken) throw new Error('no node here')
    return { value: { pid: 1 } }
  })
  on('process.read', async () => {
    while (!queue.length) await new Promise<void>(resolve => { wake = resolve })
    return { value: queue.shift() as { stream: 'stdout'; text: string } }
  })
  on('process.send', (_, e) => {
    const line = JSON.parse(e.text)
    if (!line.once) w.told.push(line)
    else {
      w.asked++
      if (w.once !== undefined) queue.push({ stream: 'stdout', text: `${JSON.stringify({ once: w.once })}\n` })
      wake()
    }
    return { value: undefined }
  })
  const settle = async () => {
    for (let i = 0; i < 12; i++) await clock.advance(1)
  }
  const push = async (piece: unknown) => {
    queue.push(piece)
    wake()
    await settle()
  }
  const print = (line: unknown) =>
    push({ stream: 'stdout', text: `${typeof line === 'string' ? line : JSON.stringify(line)}\n` })
  const nodes = () => JSON.parse(files.get(`${DIR}/graph.json`)!).nodes as Record<string, any>
  const note = (id: string) => files.get(`${DIR}/nodes/${id}.md`) ?? ''
  const pass = async (ms: number) => {
    await clock.advance(ms)
    await settle()
  }
  return { w, settle, pass, push, print, nodes, note }
}

const KEY = 'k'.repeat(43)
const LOCAL = 'http://127.0.0.1:4747/'
const FAR = 'http://127.0.0.1:4748/'
const SHARED = 'https://machine.example.ts.net:8747/'
const RELAY = 'https://computer.example.ts.net:8748/'
const SOCKET = '/home/you/.local/state/concept-wiki/map-server.sock'
const SERVE = 'sudo tailscale serve --bg --https=8747 http://127.0.0.1:4747'
const RELAY_SERVE = 'sudo tailscale serve --bg --https=8748 http://127.0.0.1:4748'
const signedIn = (address: string) => `${address}#key=${KEY}`
const once = (address: string) => `${address}#once=${CODE}`
// A server that nobody has come to yet, and that is in no tailnet.
const up = (more = {}) => ({ address: {
  machine: 'server', local: LOCAL, tailscale: 'off', tailnet: '', serve: '',
  far: 'never', seen: 0, remote: FAR, ssh: `ssh -L 4748:${SOCKET} server`, config: `Host server\n  LocalForward 4748 ${SOCKET}`, sshNote: '',
  relay: '', relayUse: 'never', isRelayMine: false, relayServe: RELAY_SERVE, key: KEY, note: '', ...more,
} })
const TAILNET = { tailscale: 'on', tailnet: SHARED }
const saved = (told: Record<string, unknown>[]) => told.filter(one => one.state === 'saved').map(one => one.id)

/** Runs /concepts map, with the server saying this of the address, and `code` when it is asked for one. */
async function mapped($: any, on: On, more = {}, env = {}, code: string | undefined = CODE) {
  const at = world(on, undefined, env)
  at.w.once = code
  await $.session.start(start)
  const ran = $.command.run(run('map'))
  await at.settle()
  await at.print(up(more))
  const { text } = await ran
  const ui = await $.ui.mount(PANE)
  const all = async (type = 'Text') => (await ui.findAll({ type })).map((one: { text: string }) => one.text)
  return {
    ...at, text: text as string, ui, all,
    has: async (key: string) => (await ui.find({ type: 'Button', key })) !== undefined,
    ways: async () => (await all()).filter((text: string) => /^[✓○!] .*: /.test(text)),
    copied: async (key: string) => {
      await ui.press({ key })
      return at.w.copied.at(-1)
    },
  }
}
const OVER_SSH = { SSH_CONNECTION: '192.0.2.7 50000 192.0.2.1 22' }

test('on the own computer the address here comes first, and what is not needed says so', async ($, on) => {
  const m = await mapped($, on, { tailscale: 'none', serve: SERVE })
  expect(m.w.argv.slice(2)).toEqual([DIR, '4747'])
  expect(m.text).toBe(`This project is online on server.
The page lists the projects on that machine only.

In a browser on server itself:
${once(LOCAL)}

For your other devices, run this once on server:
${SERVE}

This link works once, and for 10 minutes.
It signs in whoever opens it first.
For another, run /concepts map.`)
  expect(await m.ways()).toEqual([
    '✓ A browser on this machine: ready',
    '○ Any device in your tailnet, a phone too: no route yet',
    '○ Your own computer, over SSH: not seen yet',
  ])
  const said = await m.all()
  for (const part of ['This project is online on server.', LOCAL, SERVE, `Host server\n  LocalForward 4748 ${SOCKET}`]) expect(said).toContain(part)
  expect(said.join('\n')).toContain('Only if you connect to this machine over SSH.')
  expect(await m.has('copy-ssh')).toBe(false)
  expect(await m.copied('link-local')).toBe(signedIn(LOCAL))
  expect(await m.copied('copy-serve')).toBe(SERVE)
  expect(await m.has('code')).toBe(false)
  // The route is there once it is looked for again.
  await m.ui.press({ key: 'recheck' })
  await m.settle()
  expect(m.w.told).toEqual([{ claim: true }])
  await m.print(up(TAILNET))
  expect((await m.ways())[1]).toBe('✓ Any device in your tailnet, a phone too: ready')
  expect(await m.copied('link-tailnet')).toBe(signedIn(SHARED))
  await m.ui.unmount()
})

test('on a server nobody has come to, the pane has all it takes, and the reply the one next step', async ($, on) => {
  const m = await mapped($, on, {}, OVER_SSH)
  expect(m.text).toBe(`This project is online on server.
The page lists the projects on that machine only.

From your own computer, first run this there:
ssh -L 4748:${SOCKET} server

Then open this on it:
${once(FAR)}

This link works once, and for 10 minutes.
It signs in whoever opens it first.
For another, run /concepts map.`)
  expect(await m.ways()).toEqual([
    '✓ A browser on this machine: ready',
    '○ Your own computer, over SSH: not seen yet',
    '○ Any device in your tailnet, a phone too: no tailnet here',
  ])
  expect(await m.copied('copy-config')).toBe(`Host server\n  LocalForward 4748 ${SOCKET}`)
  expect(await m.copied('copy-ssh')).toBe(`ssh -L 4748:${SOCKET} server`)
  expect(await m.copied('link-ssh')).toBe(signedIn(FAR))
  const said = (await m.all()).join('\n')
  for (const part of ['must end on server,', 'take the next free number', "Tailscale isn't running on server"]) expect(said).toContain(part)
  await m.ui.unmount()
})

test('once SSH is seen to work it comes first, with its own port and no more of the setup', async ($, on) => {
  const seen = Date.now() - 3 * 3_600_000
  const at = { far: 'now', seen, remote: 'http://127.0.0.1:4760/' }
  const m = await mapped($, on, at, OVER_SSH)
  expect(m.text).toContain(`On your own computer, over SSH:\n${once('http://127.0.0.1:4760/')}\n`)
  expect(m.text).not.toContain('ssh -L')
  expect(await m.ways()).toEqual([
    '✓ Your own computer, over SSH: working now',
    '✓ A browser on this machine: ready',
    '○ Through your own computer to your tailnet, a phone too: not seen yet',
  ])
  expect(await m.copied('link-ssh')).toBe(signedIn('http://127.0.0.1:4760/'))
  expect(await m.has('copy-relay')).toBe(false)
  await m.ui.press({ key: 'how-relay' })
  expect(await m.copied('copy-relay')).toBe(RELAY_SERVE)
  expect((await m.all()).join()).not.toContain('LocalForward')
  await m.print(up({ ...at, far: 'before' }))
  expect((await m.ways())[0]).toBe('✓ Your own computer, over SSH: set up, last used 3 h ago')
  // With a route of its own, there is no need to go through another computer.
  await m.print(up({ ...at, ...TAILNET }))
  expect(await m.ways()).toEqual([
    '✓ Your own computer, over SSH: working now',
    '✓ Any device in your tailnet, a phone too: ready',
    '✓ A browser on this machine: ready',
  ])
  await m.ui.unmount()
})

test('a name that came without the key gets none until the person says it is theirs', async ($, on) => {
  const at = { far: 'now', relay: RELAY, relayUse: 'now' }
  const m = await mapped($, on, at, OVER_SSH)
  expect(m.text).not.toContain(RELAY)
  expect(m.text).toContain('\n/concepts map trust computer.example.ts.net:8748')
  expect((await m.ways())[1]).toBe('! Through your own computer to your tailnet, a phone too: check the name')
  expect((await m.all()).join('\n')).toContain('Check that this is your own computer.')
  expect([await m.has('link-relay'), await m.has('code')]).toEqual([false, false])
  await m.ui.press({ key: 'mine' })
  expect((await m.ways())[1]).toBe('✓ Through your own computer to your tailnet, a phone too: working now')
  expect(await m.copied('link-relay')).toBe(signedIn(RELAY))
  // It holds while the address is said again or the map is asked for, and for this name alone.
  await m.print(up({ ...at, relayUse: 'before' }))
  expect((await m.ways())[1]).toBe('✓ Through your own computer to your tailnet, a phone too: set up')
  const again = $.command.run(run('map'))
  await m.settle()
  await m.print(up(at))
  await again
  expect(await m.copied('link-relay')).toBe(signedIn(RELAY))
  await m.ui.press({ key: 'code' })
  expect(await m.has('hide')).toBe(true)
  await m.print(up({ ...at, relay: 'https://other.example.ts.net/' }))
  expect([await m.has('hide'), await m.has('link-relay'), await m.has('mine')]).toEqual([false, false, true])
  // One that came with the key needs no word from anybody.
  await m.print(up({ ...at, isRelayMine: true }))
  // The code that was open for another name stays away.
  expect([await m.has('hide'), await m.copied('link-relay')]).toEqual([false, signedIn(RELAY)])
  await m.ui.unmount()
})

test('the QR code shows after a press alone, and goes with the view', async ($, on) => {
  const m = await mapped($, on, TAILNET)
  const isDrawn = async () => (await m.all()).some((line: string) => /[▀▄█]/.test(line))
  expect(await isDrawn()).toBe(false)
  await m.ui.press({ key: 'code' })
  const lines = (await m.all()).filter((line: string) => /^[ ▀▄█]+$/.test(line))
  expect(lines).toEqual(linesOf(qrOf(signedIn(SHARED))!))
  expect((await m.all()).join()).not.toContain(KEY)
  // News of the address leaves it there.
  await m.print(up({ ...TAILNET, far: 'now' }))
  expect(await isDrawn()).toBe(true)
  await m.ui.redraw({ ...PANE.props, bodyColumns: 44 })
  expect(await isDrawn()).toBe(false)
  expect((await m.all()).join()).toContain('needs a pane 45 columns wide, and this one has 44')
  await m.ui.redraw({ ...PANE.props, bodyColumns: 45, scroll: { offset: 0, bodyRows: 25 } })
  expect(await isDrawn()).toBe(false)
  expect((await m.all()).join()).toContain('needs a pane 26 rows high, and this one has 25')
  await m.ui.redraw({ ...PANE.props, bodyColumns: 45, scroll: { offset: 0, bodyRows: 26 } })
  expect(await isDrawn()).toBe(true)
  await m.ui.press({ key: 'hide' })
  expect([await isDrawn(), await m.has('code')]).toEqual([false, true])
  // Whatever else is shown, it is not there when the map is shown again.
  const toList = async () => {
    await m.ui.press({ key: 'map' })
    await m.ui.press({ key: 'graph' })
  }
  for (const leave of [toList, () => m.print({ open: 'mutex' })]) {
    await m.ui.press({ key: 'code' })
    expect(await isDrawn()).toBe(true)
    await leave()
    expect(await isDrawn()).toBe(false)
    const again = $.command.run(run('map'))
    await m.settle()
    await m.print(up(TAILNET))
    await again
    expect([await isDrawn(), await m.has('code')]).toEqual([false, true])
  }
  await m.ui.unmount()
})

test('what is in the way is said: Funnel, a taken port, no socket, an older version', async ($, on) => {
  const m = await mapped($, on, { tailscale: 'public', serve: SERVE })
  expect((await m.ways())[1]).toBe('! Any device in your tailnet, a phone too: open to the internet, so ignored')
  expect(await m.copied('copy-serve')).toBe(SERVE)
  const says = async (part: string) => expect((await m.all()).join('\n')).toContain(part)
  await says('has Funnel on')
  await m.print(up({ note: 'Port 4747 is taken.', local: 'http://127.0.0.1:5000/', tailscale: 'none' }))
  await says('Port 4747 is taken.')
  await says('which is taken now')
  expect(await m.has('copy-serve')).toBe(false)
  expect(await m.copied('link-local')).toBe(signedIn('http://127.0.0.1:5000/'))
  await m.print(up({ sshNote: 'SSH has no socket here.', config: '', far: 'unknown', remote: '' }))
  await says('SSH has no socket here.')
  expect(await m.has('copy-config')).toBe(false)
  expect((await m.ways()).at(-1)).toContain('! Your own computer, over SSH: only by the port')
  // As version 0.4.0 has it, once the session's own server has filled in what it can.
  const { machine, local, remote, ssh, config, key } = up().address
  await m.print({ address: { machine, local, tailnet: '', remote, ssh, config, sshNote: '', key, note: '', service: 'other', far: 'unknown', tailscale: 'unknown' } })
  expect(await m.ways()).toEqual(['✓ A browser on this machine: ready', "○ Any device in your tailnet, a phone too: can't tell", "○ Your own computer, over SSH: can't tell"])
  await says('An older version serves the page')
  expect(await m.copied('copy-config')).toBe(config)
  await m.ui.unmount()
})

test('a copy that fails is said', async ($, on) => {
  const m = await mapped($, on)
  m.w.isCopyable = false
  await m.ui.press({ key: 'link-local' })
  expect(m.w.toasts).toHaveLength(1)
  expect(m.w.toasts[0]).not.toContain(KEY)
  // The address can be selected instead, and now the key as well.
  expect(await m.all()).toContain(`#key=${KEY}`)
  await m.ui.press({ key: 'link-local' })
  expect(await m.all()).toContain(`#key=${KEY}`)
  await m.ui.unmount()
})

test('the key is in the pane only once it is folded out, and what keeps it safe always', async ($, on) => {
  const m = await mapped($, on)
  const said = async () => (await m.all()).join('\n')
  expect(await said()).not.toContain(KEY)
  expect(await said()).toContain('Keep the link to yourself')
  await m.ui.press({ key: 'how-key' })
  expect(await m.all()).toContain(`#key=${KEY}`)
  await m.ui.press({ key: 'how-key' })
  expect(await said()).not.toContain(KEY)
  await m.ui.unmount()
})

test('once one way leads here from elsewhere, the others are a line each, and open in place', async ($, on) => {
  const m = await mapped($, on, { tailscale: 'none', serve: SERVE }, OVER_SSH)
  const folds = async () => (await m.ui.findAll({ type: 'Button' })).map((one: { key: string }) => one.key).filter((key: string) => /^how-(?!key)/.test(key))
  expect([await folds(), await m.has('copy-ssh'), await m.has('copy-serve')]).toEqual([[], true, true])
  await m.print(up(TAILNET))
  expect(await m.ways()).toEqual([
    '✓ Any device in your tailnet, a phone too: ready',
    '✓ A browser on this machine: ready',
    '○ Your own computer, over SSH: not seen yet',
  ])
  expect([await folds(), await m.has('copy-ssh'), await m.has('link-ssh')]).toEqual([['how-ssh'], false, false])
  await m.ui.press({ key: 'how-ssh' })
  expect(await m.copied('copy-config')).toBe(`Host server\n  LocalForward 4748 ${SOCKET}`)
  expect(await m.copied('link-ssh')).toBe(signedIn(FAR))
  await m.ui.press({ key: 'how-ssh' })
  expect(await m.has('copy-config')).toBe(false)
  // What needs a look is never folded away, and a name that waits for a word is no way yet.
  await m.print(up({ ...TAILNET, sshNote: 'SSH has no socket here.', config: '' }))
  expect([await folds(), await m.has('copy-ssh')]).toEqual([[], true])
  await m.print(up({ far: 'now', tailscale: 'public', serve: SERVE, relay: RELAY }))
  expect([await folds(), await m.has('copy-serve'), await m.has('mine')]).toEqual([[], true, true])
  await m.print(up({ tailscale: 'none', serve: SERVE, relay: RELAY }))
  expect([await folds(), await m.has('copy-ssh'), await m.has('copy-serve')]).toEqual([[], true, true])
  await m.ui.unmount()
})

test('going back to the map shows it as it is, and asks for nothing', async ($, on) => {
  const m = await mapped($, on)
  await m.ui.press({ key: 'graph' })
  await m.ui.press({ key: 'map' })
  await m.settle()
  expect((await m.ways()).length).toBe(3)
  expect(m.w.told).toEqual([])
  await m.ui.unmount()
})

test('a session that is on no page says why, and tries again when asked', async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  const first = $.command.run(run('map'))
  await settle()
  await print(up())
  await first
  await print({ address: null, note: 'Another version is there.' })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'Another version is there.' })).toBeDefined()
  await ui.press({ key: 'claim' })
  await settle()
  expect(w.told).toEqual([{ claim: true }])
  await print(up())
  expect(await ui.find({ type: 'Text', text: LOCAL })).toBeDefined()
  await ui.unmount()
})

test('a map that is refused is told in the reply, at once', async ($, on) => {
  const { settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map'))
  await settle()
  await print({ address: null, note: 'Another version is there.' })
  expect((await ran).text).toContain('Another version is there.')
})

test('the pane says whether the service runs, and when to install it again', async ($, on) => {
  const { settle, print } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  const ui = await $.ui.mount(PANE)
  const says = async (part: RegExp) => expect(await ui.find({ type: 'Text', text: part })).toBeDefined()
  await print(up())
  await says(/how to keep it up/)
  await print(up({ service: 'on' }))
  await says(/service is running, so/)
  await print(up({ service: 'other' }))
  await says(/another version than this session/)
  await ui.unmount()
})

test('the command for the service is shown and not run', { options: { mapPort: 4750 } }, async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  const { text } = await $.command.run(run('map service'))
  await settle()
  expect(text).toMatch(/^node \S+\/map\/service\.mjs install --port 4750$/m)
  expect(w.ran).toEqual([])
  expect(w.argv).toEqual([])
})

test('a reset makes the key in a process of its own, and shows the new link', async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map reset'))
  await settle()
  expect(w.ran.map(argv => argv[1]!.split('/').at(-1))).toEqual(['reset.mjs'])
  await print(up())
  const { text } = await ran
  expect(text).toBe('Every browser is signed out, and no link from before works any more.\nFor a new link, run /concepts map.')
  expect(w.asked).toBe(0)
})

test('the reply has what is in the way too, and nothing of the key', async ($, on) => {
  const m = await mapped($, on, { local: 'http://127.0.0.1:5000/', note: 'Port 4747 is taken.', sshNote: 'Mind the port.' }, OVER_SSH)
  for (const part of ['Port 4747 is taken.', `ssh -L 4748:${SOCKET} server`, `Then open this on it:\n${once(FAR)}`, 'Mind the port.']) expect(m.text).toContain(part)
  expect(m.text).not.toContain('key=')
  expect(m.text).not.toContain(KEY)
  await m.ui.unmount()
})

/** Runs a command, with the server saying this of the address after each time it is asked anew. */
async function said($: any, m: { settle: () => Promise<void>; print: (line: unknown) => Promise<void> }, args: string, more = {}, kind?: string) {
  const ran = $.command.run(run(args, kind))
  await m.settle()
  await m.print(up(more))
  return (await ran).text as string
}

test('a phone gets all it needs in the chat: links on lines of their own, that work once', async ($, on) => {
  const m = await mapped($, on, { ...TAILNET, far: 'now' }, OVER_SSH)
  expect(m.text).toBe(`This project is online on server.
The page lists the projects on that machine only.

On your own computer, over SSH:
${once(FAR)}

On any device in your tailnet:
${once(SHARED)}

Use one of these links: together they work once, and for 10 minutes.
It signs in whoever opens it first.
For another, run /concepts map.`)
  // Each time the command is run there is one more, and at no other time.
  expect(m.w.asked).toBe(1)
  await m.print(up(TAILNET))
  await m.ui.press({ key: 'graph' })
  await m.ui.press({ key: 'map' })
  await m.settle()
  expect(m.w.asked).toBe(1)
  m.w.once = 'f'.repeat(32)
  expect(await said($, m, 'map', TAILNET, 'bridge')).toContain(`\n${SHARED}#once=${'f'.repeat(32)}\n`)
  expect(m.w.asked).toBe(2)
  // The pane has the lasting link still, and nothing of a code.
  expect(await m.copied('link-tailnet')).toBe(signedIn(SHARED))
  expect((await m.all()).join()).not.toContain('once=')
  await m.ui.unmount()
})

test('the key is in nothing that a command answers', async ($, on) => {
  const m = await mapped($, on, { far: 'now', relay: RELAY, ...TAILNET }, OVER_SSH)
  const texts = [m.text]
  for (const args of ['map', 'map trust x', 'map trust', 'map trust computer.example.ts.net:8748', 'map', 'map reset']) texts.push(await said($, m, args, { far: 'now', relay: RELAY, ...TAILNET }))
  m.w.once = ''
  texts.push(await said($, m, 'map', TAILNET))
  for (const args of ['map service', 'help']) texts.push((await $.command.run(run(args))).text ?? '')
  expect(texts).toHaveLength(10)
  for (const text of texts) {
    expect(text).not.toContain(KEY)
    expect(text).not.toContain('key=')
  }
  await m.ui.unmount()
})

test('a computer in between gets a link in the chat once the person has typed its name', async ($, on) => {
  const at = { relay: RELAY, relayUse: 'now' }
  const m = await mapped($, on, at, OVER_SSH)
  // A name that isn't confirmed gets no link, and with nothing else to open no code is made.
  const asks = `A device came in through computer.example.ts.net:8748 and isn't signed in.
Only if that is your own computer, run this to get a link for it:
/concepts map trust computer.example.ts.net:8748`
  expect(m.text).toBe(`This project is online on server.
The page lists the projects on that machine only.

${asks}

The other ways to the page are in the Concepts pane.`)
  for (const name of ['', ' other.example.ts.net:8748', ' computer.example.ts.net', ' computer.example.ts.net:8749', ' x.computer.example.ts.net:8748']) {
    expect(await said($, m, `map trust${name}`, at)).toBe(`That is not the name seen now.\n\n${asks}`)
  }
  expect(m.w.asked).toBe(0)
  expect(await m.has('mine')).toBe(true)
  // Another one came in since the name was shown.
  const other = 'https://other.example.ts.net/'
  expect(await said($, m, 'map trust computer.example.ts.net:8748', { ...at, relay: other })).toContain('/concepts map trust other.example.ts.net')
  expect([m.w.asked, await m.has('mine')]).toEqual([0, true])

  const link = `In your tailnet, through your own computer:\n${once(RELAY)}\n`
  expect(await said($, m, 'map trust computer.example.ts.net:8748', at)).toBe(`computer.example.ts.net:8748 counts as your own computer for as long as this session is open.

${link}
This link works once, and for 10 minutes.
It signs in whoever opens it first.
For another, run /concepts map.`)
  expect([m.w.asked, await m.has('mine'), await m.copied('link-relay')]).toEqual([1, false, signedIn(RELAY)])
  expect(await said($, m, 'map', at)).toContain(link)
  // Said twice, or in full as a browser shows it, it is the same name.
  expect(await said($, m, `map trust ${RELAY}`, at)).toContain(link)
  expect(await said($, m, 'map trust other.example.ts.net', at)).toContain('computer.example.ts.net:8748 counts as your own computer already.')
  // It holds for this name alone.
  const next = await said($, m, 'map', { ...at, relay: other })
  expect(next).toContain('/concepts map trust other.example.ts.net')
  expect(next).not.toContain('once=')
  await m.ui.unmount()
})

test('with no computer in between, or no map, a name is answered plainly', async ($, on) => {
  const m = await mapped($, on, {}, OVER_SSH)
  expect(await said($, m, 'map trust computer.example.ts.net:8748')).toContain('No device has come in through another computer yet.')
  const ran = $.command.run(run('map trust computer.example.ts.net:8748'))
  await m.settle()
  await m.print({ address: null, note: 'Another version is there.' })
  expect((await ran).text).toContain('Another version is there.')
  expect(m.w.asked).toBe(1)
  // Any other words after it are a concept's title.
  await $.command.run(run('map trust in maps'))
  await m.settle()
  expect(Object.keys(m.nodes())).toContain('map-trust-in-maps')
  await m.ui.unmount()
})

test('a hub that is too old for a code gives plain addresses, and the chat says what to do', async ($, on) => {
  const m = await mapped($, on, { ...TAILNET, service: 'other' }, OVER_SSH, '')
  expect(m.text).toContain(`On any device in your tailnet:\n${SHARED}\n\nThe map's service is of an older version`)
  expect(m.text).toContain('\n/concepts map service gives the command')
  expect(m.text).toContain('the link is in the Concepts pane.')
  const text = await said($, m, 'map', TAILNET)
  expect(text).toContain(`${SHARED}\n\nAn older session serves the page`)
  expect(text).toContain('Restart the sessions')
  // Something that is no code goes into no link.
  for (const odd of ['short', 'Z'.repeat(32), `${CODE}\n${CODE}`, `${CODE}&x`]) {
    m.w.once = odd
    expect(await said($, m, 'map', TAILNET)).toBe(text)
  }
  m.w.once = ''
  // The name of a computer in between can be confirmed all the same.
  expect(await said($, m, 'map trust computer.example.ts.net:8748', { relay: RELAY })).toContain(`through your own computer:\n${RELAY}\n\nAn older session`)
  await m.ui.unmount()
})

test('a hub that says nothing of a code is not waited for longer than 2 seconds', async ($, on) => {
  const m = await mapped($, on, TAILNET, OVER_SSH)
  m.w.once = undefined
  const ran = $.command.run(run('map'))
  let text = ''
  void ran.then(got => { text = got.text ?? '' })
  await m.settle()
  await m.print(up(TAILNET))
  expect([m.w.asked, text]).toEqual([2, ''])
  await m.pass(2000)
  expect(text).toContain(`${SHARED}\n\nNo sign-in link could be made just now.`)
  // One that comes late is nobody's.
  await m.print({ once: 'e'.repeat(32) })
  m.w.once = CODE
  expect(await said($, m, 'map', TAILNET)).toContain(once(SHARED))
  await m.ui.unmount()
})

test('only the person gets a link, or can say whose computer it is', async ($, on) => {
  const at = { ...TAILNET, relay: RELAY }
  const m = await mapped($, on, at, OVER_SSH)
  expect(m.w.asked).toBe(1)
  for (const kind of ['plugin', 'peer', 'channel', 'scheduled-trigger']) {
    const text = await said($, m, 'map', at, kind)
    expect(text).toContain(`${SHARED}\n\nFor a link that signs a browser in, run /concepts map yourself.`)
    expect((await $.command.run(run('map trust computer.example.ts.net:8748', kind))).text).toContain('Only you can say')
  }
  expect([m.w.asked, await m.has('mine')]).toEqual([1, true])
  await m.ui.unmount()
})

for (const mapPort of [80, 70_000, 47.5]) {
  test(`port ${mapPort} is refused in words`, { options: { mapPort } }, async ($, on) => {
    const { w } = world(on)
    await $.session.start(start)
    expect((await $.command.run(run('map'))).text).toContain('Map port')
    expect(w.argv).toEqual([])
  })
}

test('the map starts with the session only when that is set', async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  await settle()
  expect(w.argv).toEqual([])
})

const WITH = { options: { mapWithSession: true, mapPort: 4750 } }

test('set to, it starts with a session, waits for the port and leaves the view', WITH, async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  await settle()
  expect(w.argv.slice(2)).toEqual([DIR, '4750', '--wait'])
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'open-mutex' })).toBeDefined()
  await ui.unmount()
})

test('asked for while it is starting, it still claims the address', WITH, async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map'))
  await settle()
  expect(w.told).toEqual([{ claim: true }])
  await print(up())
  expect((await ran).text).toContain(LOCAL)
})

test('it does not start where there are no concepts', WITH, async ($, on) => {
  const { w, settle } = world(on, null)
  await $.session.start(start)
  await settle()
  expect(w.argv).toEqual([])
})

test('the first concept made in the terminal puts the project online, and later ones start nothing', WITH, async ($, on) => {
  const { w, settle, push, nodes } = world(on, null)
  await $.session.start(start)
  await $.command.run(run('Mutex'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(w.argv.slice(2)).toEqual([DIR, '4750', '--wait'])
  // One that has failed is not started again by the next concept.
  await push({ exit: { code: 1, signal: null } })
  w.argv = []
  await $.command.run(run('Semaphore'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex', 'semaphore'])
  expect(w.argv).toEqual([])
})

test('with the setting off the first concept starts nothing', async ($, on) => {
  const { w, settle, nodes } = world(on, null)
  await $.session.start(start)
  await $.command.run(run('Mutex'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(w.argv).toEqual([])
})

test('with the setting on but nobody at the terminal, the first concept starts nothing', WITH, async ($, on) => {
  const { w, settle, nodes } = world(on, null)
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false })
  await $.command.run(run('Mutex'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(w.argv).toEqual([])
})

test('a map that cannot start leaves the first concept and its answer alone', WITH, async ($, on) => {
  const { w, settle, nodes, note } = world(on, null)
  w.isBroken = true
  await $.session.start(start)
  expect((await $.command.run(run('Mutex'))).text).toContain('Mutex')
  await settle()
  expect(w.argv).toHaveLength(5)
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(note('mutex')).toContain('A lock.')
})

test('it does not start with nobody at the terminal', WITH, async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false })
  await settle()
  expect(w.argv).toEqual([])
})

test('a question from the map is answered in its concept, and the terminal stays put', async ($, on) => {
  const { w, settle, print, note } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'why lock?' } })

  expect(note('mutex')).toContain('why lock?')
  expect(note('mutex')).toContain('A lock.')
  expect(w.told[0]).toEqual({ id: 'mutex', state: 'answering' })
  // The reply as far as it was written, before word that it is saved.
  expect(w.told.at(-2)).toEqual({ id: 'mutex', state: 'answering', text: 'A lock.' })
  expect(w.told.at(-1)).toEqual({ id: 'mutex', state: 'saved', reason: '' })
  expect(w.scrolls).toBe(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: LOCAL })).toBeDefined()
  await ui.unmount()
})

test('a failed answer is reported to the map', async ($, on) => {
  const { w, settle, print } = world(on)
  w.answer = ''
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'why lock?' } })
  expect(w.told.at(-1)).toMatchObject({ id: 'mutex', state: 'failed' })
  expect(w.told.at(-1)!.reason).not.toBe('')
  expect(w.toasts).toEqual([])
})

test('a concept that is answering in the terminal takes no question from the map', async ($, on) => {
  const { w, settle, print, note } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'first?' } })
  await print({ open: 'mutex' })
  let go = () => {}
  w.hold = new Promise(resolve => { go = resolve })
  const ui = await $.ui.mount(PANE)
  // Not awaited: it settles once the answer is there.
  const typed = ui.input({ key: 'ask', text: 'from here?' })
  await settle()
  await print({ ask: { id: 'mutex', question: 'from the map?' } })
  expect(w.told.at(-1)).toMatchObject({ state: 'failed', reason: 'Still answering the last question here.' })
  go()
  await settle()
  await typed
  expect(note('mutex')).toContain('from here?')
  expect(note('mutex')).not.toContain('from the map?')
  await print({ ask: { id: 'mutex', question: 'and now?' } })
  expect(w.told.at(-1)).toMatchObject({ state: 'saved' })
  await ui.unmount()
})

test('the map makes a concept by title, and asks there', async ($, on) => {
  const { w, settle, print, nodes, note } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ make: { job: 'j1', title: ' Read  lock ', quote: 'many readers', question: 'when?', parent: '' } })
  expect(nodes()['read-lock']).toMatchObject({ title: 'Read lock', quote: 'many readers', parent: null, questions: 1 })
  expect(note('read-lock')).toContain('when?')
  expect(w.told[0]).toEqual({ made: { job: 'j1', id: 'read-lock', isAsking: true } })
  expect(saved(w.told)).toEqual(['read-lock'])

  // With no question, a new one explains itself; a known one, by any name, is only found.
  await print({ make: { job: 'j2', title: 'Semaphore' } })
  expect(note('semaphore')).toContain('Explain Semaphore.')
  w.told = []
  await print({ make: { job: 'j3', title: 'lock' } })
  expect(w.told).toEqual([{ made: { job: 'j3', id: 'mutex', isAsking: false } }])
  await print({ make: { job: 'j4', title: 'lock', quote: 'held', question: 'why?' } })
  expect(note('mutex')).toContain('> held\n\nwhy?')

  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: LOCAL })).toBeDefined()
  expect(w.scrolls).toBe(0)
  await ui.unmount()
})

test('a term from a chat becomes its child, with the passage it stands in', async ($, on) => {
  const { w, settle, print, nodes } = world(on)
  w.answer = 'First.\n\nIt can [[Deadlock]] when two wait.'
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'why lock?' } })
  await print({ make: { job: 'j', title: 'Deadlock', quote: '', question: '', parent: 'mutex' } })
  expect(nodes().deadlock).toMatchObject({ parent: 'mutex', quote: 'It can Deadlock when two wait.' })
})

test('an answer from the map is stopped by the map', async ($, on) => {
  const { w, settle, print } = world(on)
  let go = () => {}
  w.hold = new Promise(resolve => { go = resolve })
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'why lock?' } })
  expect(w.told).toEqual([{ id: 'mutex', state: 'answering' }])
  // Of another concept, or of none, it stops nothing.
  for (const stop of ['other', 'constructor', '', 7, {}]) await print({ stop })
  expect(w.told).toHaveLength(1)
  await print({ stop: 'mutex' })
  // The engine then gives no answer, and why is not the model's doing.
  w.answer = ''
  go()
  await settle()
  expect(w.told.at(-1)).toEqual({ id: 'mutex', state: 'failed', reason: 'stopped' })
  // The next one is answered as ever.
  w.answer = 'A lock.'
  w.hold = undefined
  await print({ ask: { id: 'mutex', question: 'and now?' } })
  expect(w.told.at(-1)).toMatchObject({ id: 'mutex', state: 'saved' })
})

test('the map marks a concept as still unclear, and asked twice it stays so', async ($, on) => {
  const { w, settle, print, nodes, note } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  for (const isUnclear of [true, true]) {
    await print({ unclear: { id: 'mutex', isUnclear } })
    expect(nodes().mutex.isUnclear).toBe(true)
  }
  expect(note('mutex')).toContain('Mutex')
  await print({ unclear: { id: 'mutex', isUnclear: false } })
  expect(nodes().mutex.isUnclear).toBe(false)
  const before = [...w.files]
  for (const unclear of [7, {}, { id: 'mutex' }, { id: 'mutex', isUnclear: 'yes' }, { id: 'nothing', isUnclear: true }, { id: 'constructor', isUnclear: true }]) await print({ unclear })
  expect([...w.files]).toEqual(before)
  expect(w.toasts).toEqual([])
})

test('at most three answers from the map are written at once', async ($, on) => {
  const { w, settle, print, nodes } = world(on)
  let go = () => {}
  w.hold = new Promise(resolve => { go = resolve })
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  for (const title of ['A', 'B', 'C', 'D']) await print({ make: { job: title, title } })
  expect(Object.keys(nodes()).sort()).toEqual(['a', 'b', 'c', 'mutex'])
  expect(w.told.at(-1)).toMatchObject({ made: { job: 'D' } })
  expect((w.told.at(-1) as any).made.reason).toContain('already')
  await print({ ask: { id: 'mutex', question: 'why?' } })
  expect(w.told.at(-1)).toMatchObject({ id: 'mutex', state: 'failed' })
  go()
  await settle()
  expect(saved(w.told).sort()).toEqual(['a', 'b', 'c'])
  await print({ make: { job: 'D', title: 'D' } })
  expect(saved(w.told)).toContain('d')
})

test('lines that make no sense are passed over, and the map goes on', async ($, on) => {
  const { w, settle, print, push } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  const before = [...w.files]
  for (const line of [
    'not json {', 'null', '7', '[]', '{"address":5}', '{"address":{"local":{}}}', '{"open":{}}', '{"open":"../x"}', '{"ask":"mutex"}',
    '{"make":7}', '{"make":{"title":"No job"}}',
    { ask: { id: 'nothing', question: 'hm?' } },
    { ask: { id: '../../x', question: 'hm?' } },
    { ask: { id: 'constructor', question: 'hm?' } },
    { ask: { id: ['mutex'], question: 'hm?' } },
    { ask: { id: 'mutex', question: 5 } },
    { ask: { id: 'mutex', question: '  ' } },
    { ask: { id: 'mutex', question: 'x'.repeat(20_000) } },
  ]) await print(line)
  expect(w.told).toEqual([])
  for (const title of ['', '../..', ['x'], 'x'.repeat(81)]) await print({ make: { job: 'j', title } })
  expect(w.told).toHaveLength(4)
  for (const one of w.told as any[]) expect(one.made.reason).toBeDefined()
  expect([...w.files]).toEqual(before)
  expect(w.toasts).toEqual([])

  // A line may come in pieces.
  await push({ stream: 'stdout', text: '{"ask":{"id":"mutex",' })
  await push({ stream: 'stdout', text: '"question":"why?"}}\n' })
  expect(w.told.at(-1)).toMatchObject({ state: 'saved' })
})

test('a line for a way that does not work says how it stands, as in full', async ($, on) => {
  const m = await mapped($, on, { far: 'now', tailscale: 'none', serve: SERVE }, OVER_SSH)
  const tailnet = async () => (await m.ways()).find((one: string) => one.includes('Any device'))
  expect(await tailnet()).toBe('○ Any device in your tailnet, a phone too: no route yet')
  await m.print(up({ far: 'unknown', tailscale: 'on', tailnet: SHARED }))
  expect((await m.ways()).at(-1)).toBe("○ Your own computer, over SSH: can't tell")
  await m.ui.unmount()
})

// What Node writes when a script of its ends with an error, in two pieces.
const CRASH = [`node:events:505
    throw er; // Unhandled 'error' event
    ^

Error: listen EACCES: permission de`, `nied 127.0.0.1:4747
    at Server.listen (node:net:2648:5)
Emitted 'error' event on Server instance at:
    at emitErrorNT (node:net:2485:8) {
  code: 'EACCES',
  [cause]: TypeError: inner
}

Node.js v26.15.1
`]

test('when the server crashes, the pane names the error and not the version of Node', async ($, on) => {
  const { settle, push } = world(on)
  await $.session.start(start)
  const ui = await $.ui.mount(PANE)
  const endsWith = async (...pieces: string[]) => {
    void $.command.run(run('map'))
    await settle()
    for (const text of pieces) await push({ stream: 'stderr', text })
    await push({ exit: { code: 1, signal: null } })
    const said = (await ui.findAll({ type: 'Text' })).map((one: { text: string }) => one.text)
    return said.find((one: string) => one.startsWith("The map isn't running"))
  }
  expect(await endsWith(...CRASH)).toBe("The map isn't running: Error: listen EACCES: permission denied 127.0.0.1:4747")
  expect(await endsWith('a.mjs:1\n  ^\n\nOdd [Error]: odd one\n    at a.mjs:1:35\n\nNode.js v26.15.1\n')).toBe("The map isn't running: Odd [Error]: odd one")
  expect(await endsWith('plain\n(Use `node --trace-uncaught ...` to show where the exception was thrown)\n\nNode.js v26.15.1\n')).toBe("The map isn't running: plain")
  expect(await endsWith()).toBe("The map isn't running: it stopped")
  await ui.unmount()
})

test('when the server ends, the pane says why and can start it again', async ($, on) => {
  const { settle, print, push } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await push({ stream: 'stderr', text: 'no room\n' })
  await push({ exit: { code: 1, signal: null } })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: "The map isn't running: no room" })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'again' })).toBeDefined()
  await ui.unmount()
})
