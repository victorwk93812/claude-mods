// What the checks share: projects, sessions, and stand-ins for Tailscale and systemd.
// The key, the sockets and the list are in folders of their own: the real ones are
// never touched, nor is the usual port.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { callUp } from '../channel.mjs'
import { controlSocket, placesIn, safeName } from '../control.mjs'
import { placeOf } from '../projects.mjs'

export const mapFolder = fileURLToPath(new URL('..', import.meta.url))
export const HOST = 'machine.example.ts.net'
// Short, as the path of a socket has to be.
export const top = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'cm-'))
export const children = new Set()
// Processes a check knows by id alone.
export const pids = new Set()
after(async () => {
  for (const child of children) child.kill('SIGKILL')
  for (const pid of pids) if (isAlive(pid)) process.kill(pid, 'SIGKILL')
  await rm(top, { recursive: true, force: true })
})

/** A project's `.concepts` folder, with these concepts in it. */
export async function project(name, nodes = { mutex: { id: 'mutex', title: 'Mutex' } }) {
  const folder = join(top, name, '.concepts')
  await mkdir(join(folder, 'nodes'), { recursive: true })
  await writeFile(join(folder, 'graph.json'), JSON.stringify({ version: 1, nodes }))
  return folder
}
export const NOTE = '---\nid: "mutex"\n---\n\n# Mutex\n\n<!-- concept-wiki:user chat now -->\n### You\n\nwhy?\n\n<!-- concept-wiki:assistant chat now -->\n### Claude\n\nA lock.\n'
export const folder = await project('first-project', {
  mutex: { id: 'mutex', title: 'Mutex', session: 'private-session' },
  other: { id: 'other', title: 'Other' },
  third: { id: 'third', title: 'Third' },
  fourth: { id: 'fourth', title: 'Fourth' },
  bad: { id: '../../secret', title: 'Bad' },
  odd: null,
})
await writeFile(join(folder, 'nodes', 'mutex.md'), NOTE)
await writeFile(join(top, 'secret.md'), NOTE)
export const second = await project('second-project')
export const placeIn = dir => placeOf(dirname(dir))

// The stand-ins note their arguments. Tailscale says what is in the file beside it.
// systemd starts what the unit names, unless there is a file that says not to.
const bin = join(top, 'bin')
await mkdir(bin)
const scripts = {
  tailscale: `#!/bin/sh
echo "$*" >> "$FAKE.log"
cat "$FAKE" 2>/dev/null || { echo "not running" >&2; exit 1; }
`,
  systemctl: `#!/bin/sh
echo "$*" >> "$FAKE.systemctl"
end() { [ -f "$FAKE.pid" ] && kill "$(cat "$FAKE.pid")" 2>/dev/null; rm -f "$FAKE.pid"; sleep .3; }
case "$2" in
  show) [ -e "$FAKE.nobus" ] && { echo "Failed to connect to bus" >&2; exit 1; } ;;
  restart)
    end
    [ -e "$FAKE.still" ] && exit 0
    eval "$(sed -n 's/^ExecStart=//p' "$XDG_CONFIG_HOME/systemd/user/$3") >> \\"$FAKE.out\\" 2>&1 &"
    echo $! > "$FAKE.pid" ;;
  disable) end ;;
  is-active) kill -0 "$(cat "$FAKE.pid")" 2>/dev/null && echo active || { echo inactive; exit 3; } ;;
esac
exit 0
`,
}
for (const [name, script] of Object.entries(scripts)) {
  await writeFile(join(bin, name), script)
  await chmod(join(bin, name), 0o755)
}

export async function freePort() {
  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  return port
}

/** `at` is a port or the path of a socket. */
export function call(at, path, { method = 'GET', headers = {}, body } = {}) {
  // Plain http, as fetch won't set a Host.
  return new Promise((resolve, reject) => {
    const sending = request({ ...(typeof at === 'string' ? { socketPath: at } : { host: '127.0.0.1', port: at }), path, method, headers, agent: false }, reply => {
      let text = ''
      reply.on('data', piece => { text += piece }).on('end', () => resolve({ status: reply.statusCode, headers: reply.headers, text }))
      reply.on('error', reject)
    })
    sending.on('error', reject)
    sending.end(body)
  })
}

/** A reply that stays open: `heard` is what each `data:` line says, as it comes. */
export function listenAt(at, path, headers) {
  const line = { heard: [], signs: 0, status: 0, isOver: false, headers: {} }
  const asking = request({ host: '127.0.0.1', port: at, path, headers, agent: false }, reply => {
    let rest = ''
    Object.assign(line, { status: reply.statusCode, headers: reply.headers })
    reply.on('data', piece => {
      const parts = (rest + piece).split('\n\n')
      rest = parts.pop()
      for (const part of parts) part.startsWith('data: ') ? line.heard.push(JSON.parse(part.slice(6))) : line.signs++
    })
    reply.on('close', () => { line.isOver = true })
  })
  asking.on('error', () => { line.isOver = true })
  asking.end()
  line.close = () => asking.destroy()
  /** The text as the page puts it together. */
  line.text = () => line.heard.reduce((text, { at, add }) => text.slice(0, at) + add, '')
  return line
}

/** Looks until there is something to see. */
export async function until(look, what = 'what was waited for', ms = 12_000) {
  for (const from = Date.now(); Date.now() - from < ms; await sleep(50)) {
    const seen = await look()
    if (seen) return seen
  }
  throw new Error(`never came: ${what}`)
}

let count = 0
const envFor = ({ state, fake }) => ({
  ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state, XDG_CONFIG_HOME: `${state}-config`, FAKE: fake,
})

/** What two processes have to have in common to share a page. */
export const shared = async () => ({ state: join(top, `s${count++}`), fake: join(top, `fake-${count++}`), port: await freePort() })
export const socketIn = (state, machine = hostname()) => join(state, 'concept-wiki', `map-${safeName(machine)}.sock`)

/** The browser's end, at a port or a socket: requests for one project, signed with the key. */
export function browser({ at, key, place, run }) {
  const signed = { host: '127.0.0.1:4748', 'x-concepts-token': key }
  const b = {
    place,
    call(path, { headers, to = place, ...more } = {}) {
      const full = to === undefined ? path : `${path}${path.includes('?') ? '&' : '?'}place=${encodeURIComponent(to)}`
      return call(at, full, { headers: { ...signed, 'x-concepts-run': b.run ?? '', ...headers }, ...more })
    },
    post: (path, value, headers, to) => b.call(path, { method: 'POST', body: JSON.stringify(value), headers, to }),
    listen: (id = 'mutex', headers) => listenAt(at, `/stream?id=${id}&place=${encodeURIComponent(place)}`, { ...signed, ...headers }),
    data: async () => JSON.parse((await b.call('/data')).text),
    list: async () => JSON.parse((await call(at, '/projects', { headers: signed })).text).projects,
    chat: async (id = 'mutex') => {
      await sleep(100)
      return JSON.parse((await b.call(`/chat?id=${id}`)).text)
    },
    run,
  }
  return b
}

/**
 * A session's server, as the mod runs it. `state` holds the key, `fake` what Tailscale
 * says, `code` the folder of another version's files. SIGUSR2 puts its clock on by 10 minutes.
 */
export async function serve({ dir = folder, port, state = join(top, `s${count++}`), fake = join(top, `fake-${count++}`), machine = hostname(), isWaiting = false, isWrapped = false, isRacing = false, code = mapFolder } = {}) {
  port ??= await freePort()
  const naming = `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module'; os.hostname = () => ${JSON.stringify(machine)}; syncBuiltinESMExports()
    const now = Date.now; let past = 0; Date.now = () => now() + past; process.on('SIGUSR2', () => { past += 10 * 60_000 })`
  const argv = [process.execPath, '--import', `data:text/javascript,${encodeURIComponent(naming)}`, join(code, 'server.mjs'), dir, String(port), ...(isWaiting ? ['--wait'] : [])]
  const env = envFor({ state, fake })
  // Wrapped, the server's parent is a shell that can die without it.
  const child = isWrapped
    ? spawn('sh', ['-c', '"$@" <&3 & echo $! >&2; wait', 'sh', ...argv], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env })
    : spawn(argv[0], argv.slice(1), { env })
  children.add(child)
  const said = []
  let rest = ''
  let errors = ''
  child.stderr.on('data', text => { errors += text })
  child.stdout.on('data', text => {
    const lines = (rest + text).split('\n')
    rest = lines.pop()
    said.push(...lines.map(line => JSON.parse(line)))
  })
  let from = 0
  /** The next line that passes, after the last one heard. */
  const heard = async test => {
    let at = -1
    await until(() => {
      at = said.findIndex((one, i) => i >= from && test(one))
      return at >= 0
    }).catch(() => { throw new Error(`never said; got ${JSON.stringify(said)} ${errors}`) })
    from = at + 1
    return said[at]
  }
  const s = {
    child, said, heard, port, state, fake, errors: () => errors,
    socket: socketIn(state, machine),
    tell: value => child.stdin.write(`${JSON.stringify(value)}\n`),
    /** A code that signs one browser in, as /concepts map has it made. */
    once: async () => {
      s.tell({ once: true })
      return (await heard(one => 'once' in one)).once
    },
    /** Whether anything was asked of this session. */
    orders: () => said.filter(one => !('address' in one || 'once' in one)),
  }
  if (isRacing) return s
  const { address } = await heard(one => 'address' in one)
  s.address = address
  if (!address) return s
  s.at = Number(new URL(address.local).port)
  const b = browser({ at: s.at, key: address.key, place: placeIn(dir) })
  b.run = (await until(async () => (await b.call('/data')).status === 200 && b.data(), 'the project')).run
  return Object.assign(s, b)
}

/** Runs the service's command to its end, or with `isKept` until it is stopped. */
export async function service(args, { state, fake, code = mapFolder, isKept = false }) {
  const child = spawn(process.execPath, [join(code, 'service.mjs'), ...args], { env: envFor({ state, fake }) })
  children.add(child)
  const s = { child, text: '', code: undefined }
  for (const out of [child.stdout, child.stderr]) out.on('data', piece => { s.text += piece })
  const ended = new Promise(resolve => child.on('close', code => {
    s.code = code
    resolve()
  }))
  s.ended = ended
  if (!isKept) await ended
  return s
}

/** What the hub says of itself; undefined when there is none. */
export async function hubOf(state, machine = hostname()) {
  const path = await controlSocket(placesIn(join(state, 'concept-wiki'), machine)).living()
  if (!path) return undefined
  const { channel, said } = await callUp(path, { who: true })
  channel.close()
  return said?.hub
}
/** Of these sessions, the one that is the hub. */
export const holderOf = async (all, state = all[0].state) => {
  const { pid } = (await hubOf(state)) ?? {}
  return all.find(s => s.child.pid === pid)
}

/** A connection to the control socket, to say anything on. */
export async function controlOf(state) {
  const holder = join(state, 'concept-wiki', `holder-${safeName(hostname())}`)
  return join(holder, (await readdir(holder))[0])
}
/** Says text to a port or a socket, and gives all that comes back until it closes. */
export const sayTo = (at, text) =>
  new Promise(resolve => {
    let got = ''
    const one = typeof at === 'string' ? connect(at) : connect(at, '127.0.0.1')
    one.on('data', piece => { got += piece }).on('close', () => resolve(got)).on('error', () => undefined)
    one.end(text)
  })

/** A program of someone else's, at `port` or a free one. */
export async function strangerAt(port = 0) {
  const s = { asked: 0, server: createServer((_, response) => response.end()) }
  s.server.on('connection', () => s.asked++)
  await new Promise(resolve => s.server.listen(port, '127.0.0.1', resolve))
  s.port = s.server.address().port
  s.close = () => new Promise(resolve => s.server.close(resolve))
  return s
}
/** The files in the state folder, but for the list of projects and SSH's port, which may or may not be there yet. */
export const filesOf = async state =>
  (await readdir(join(state, 'concept-wiki'), { recursive: true })).filter(name => !/^(projects|far)-|^\.[0-9a-f]{16}$/.test(name)).sort()
export const listIn = (state, machine = hostname()) => join(state, 'concept-wiki', `projects-${safeName(machine)}.json`)
export const readList = async state => JSON.parse(await readFile(listIn(state), 'utf8')).projects

export const kill9 = child =>
  new Promise(resolve => {
    child.on('exit', resolve)
    child.kill('SIGKILL')
  })
export const isAlive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
export async function ends(pid) {
  await until(() => !isAlive(pid), '', 5000).catch(() => undefined)
  assert.equal(isAlive(pid), false, `process ${pid} is still running`)
}
