// Checks the map's server and its Markdown: node --test map/*.check.mjs
// Tailscale is a stand-in script here, and the key and sockets are in folders of their own:
// the real ones are never touched, nor is the usual port.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { connect, createServer as createRelay } from 'node:net'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { controlSocket, placesIn, safeName } from './control.mjs'
import { routesTo } from './route.mjs'
import { renderMarkdown, slug } from './text.mjs'

const here = name => fileURLToPath(new URL(name, import.meta.url))
const HOST = 'machine.example.ts.net'
// Short, as the path of a socket has to be.
const top = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'cm-'))
const children = new Set()
after(async () => {
  for (const child of children) child.kill('SIGKILL')
  await rm(top, { recursive: true, force: true })
})

async function project(name, nodes) {
  const folder = join(top, name, '.concepts')
  await mkdir(join(folder, 'nodes'), { recursive: true })
  await writeFile(join(folder, 'graph.json'), JSON.stringify({ version: 1, nodes }))
  return folder
}
const NOTE = '---\nid: "mutex"\n---\n\n# Mutex\n\n<!-- concept-wiki:user chat now -->\n### You\n\nwhy?\n\n<!-- concept-wiki:assistant chat now -->\n### Claude\n\nA lock.\n'
const folder = await project('first-project', {
  mutex: { id: 'mutex', title: 'Mutex', session: 'private-session' },
  other: { id: 'other', title: 'Other' },
  third: { id: 'third', title: 'Third' },
  fourth: { id: 'fourth', title: 'Fourth' },
  bad: { id: '../../secret', title: 'Bad' },
  odd: null,
})
await writeFile(join(folder, 'nodes', 'mutex.md'), NOTE)
await writeFile(join(top, 'secret.md'), NOTE)
const second = await project('second-project', { mutex: { id: 'mutex', title: 'Mutex' } })

// The stand-in notes its arguments and says what is in the file beside it.
const bin = join(top, 'bin')
await mkdir(bin)
await writeFile(join(bin, 'tailscale'), '#!/bin/sh\necho "$*" >> "$FAKE.log"\ncat "$FAKE" 2>/dev/null || { echo "not running" >&2; exit 1; }\n')
await chmod(join(bin, 'tailscale'), 0o755)

// As the real one says it, with a site of the person's beside the map's.
const status = (port, more = {}) => ({
  TCP: { 443: { HTTPS: true }, 8747: { HTTPS: true } },
  Web: {
    [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } },
    [`${HOST}:8747`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } },
  },
  ...more,
})

async function freePort() {
  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  return port
}

/** `at` is a port or the path of a socket. */
function call(at, path, { method = 'GET', headers = {}, body } = {}) {
  // Plain http, as fetch won't set a Host.
  return new Promise((resolve, reject) => {
    const sending = request({ ...(typeof at === 'string' ? { socketPath: at } : { host: '127.0.0.1', port: at }), path, method, headers, agent: false }, reply => {
      let text = ''
      reply.on('data', piece => { text += piece }).on('end', () => resolve({ status: reply.statusCode, headers: reply.headers, text }))
    })
    sending.on('error', reject)
    sending.end(body)
  })
}

let count = 0
/**
 * A map's server, as a session runs it. `state` holds the key, `fake` what Tailscale
 * says. One that `isRacing` may have lost the address by the time it is given back.
 */
async function serve({ dir = folder, port, state = join(top, `s${count++}`), fake = join(top, `fake-${count++}`), machine = hostname(), isWaiting = false, isWrapped = false, isRacing = false } = {}) {
  port ??= await freePort()
  const naming = `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module'; os.hostname = () => ${JSON.stringify(machine)}; syncBuiltinESMExports()`
  const argv = [process.execPath, '--import', `data:text/javascript,${encodeURIComponent(naming)}`, here('./server.mjs'), dir, String(port), ...(isWaiting ? ['--wait'] : [])]
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state, FAKE: fake }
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
    for (let i = 0; i < 240; i++) {
      const at = said.findIndex((one, i) => i >= from && test(one))
      if (at >= 0) {
        from = at + 1
        return said[at]
      }
      await sleep(50)
    }
    throw new Error(`never said; got ${JSON.stringify(said)} ${errors}`)
  }
  const tell = value => child.stdin.write(`${JSON.stringify(value)}\n`)
  const socket = join(state, 'concept-wiki', `map-${safeName(machine)}.sock`)
  const s = { child, said, heard, tell, port, state, socket, fake, errors: () => errors }
  const { address } = await heard(one => 'address' in one)
  s.address = address
  if (!address || isRacing) return s
  const at = Number(new URL(address.local).port)
  const signed = { 'x-concepts-token': address.key }
  const { run } = JSON.parse((await call(at, '/data', { headers: signed })).text)
  s.at = at
  s.run = run
  s.call = (path, { headers, ...more } = {}) => call(at, path, { headers: { ...signed, 'x-concepts-run': run, ...headers }, ...more })
  s.post = (path, value, headers) => s.call(path, { method: 'POST', body: JSON.stringify(value), headers })
  s.chat = async (id = 'mutex') => {
    await sleep(100)
    return JSON.parse((await s.call(`/chat?id=${id}`)).text)
  }
  return s
}

/** A program of someone else's, at `port` or a free one. */
async function strangerAt(port = 0) {
  const s = { asked: 0, server: createServer((_, response) => response.end()) }
  s.server.on('connection', () => s.asked++)
  await new Promise(resolve => s.server.listen(port, '127.0.0.1', resolve))
  s.port = s.server.address().port
  s.close = () => new Promise(resolve => s.server.close(resolve))
  return s
}
const filesOf = async state => (await readdir(join(state, 'concept-wiki'), { recursive: true })).sort()
const kill9 = child =>
  new Promise(resolve => {
    child.on('exit', resolve)
    child.kill('SIGKILL')
  })

const isAlive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function ends(pid) {
  for (let i = 0; i < 100 && isAlive(pid); i++) await sleep(50)
  assert.equal(isAlive(pid), false, `process ${pid} is still running`)
}

test('nothing of the project is served without the key, to a foreign Host, or through Funnel', async () => {
  const s = await serve()
  for (const path of ['/data', '/chat?id=mutex']) {
    assert.equal((await s.call(path)).status, 200)
    for (const token of ['', 'wrong', 'k'.repeat(43)]) {
      assert.equal((await s.call(path, { headers: { 'x-concepts-token': token } })).status, 401)
    }
    assert.equal((await s.call(path, { headers: { host: 'evil.example' } })).status, 403)
    assert.equal((await s.call(path, { headers: { host: `${HOST}:8747` } })).status, 403)
    assert.equal((await s.call(path, { headers: { 'tailscale-funnel-request': '?1' } })).status, 403)
    assert.equal((await s.call(path, { headers: { host: 'localhost:4748' } })).status, 200)
  }
  assert.equal((await s.post('/ask', {}, { 'x-concepts-token': '' })).status, 401)
  assert.equal((await s.post('/new', {}, { 'x-concepts-token': '' })).status, 401)
  assert.equal((await call(s.at, '/', { headers: { host: 'evil.example' } })).status, 403)
  s.child.kill()
})

test('the page needs no key and holds no data; it has one nonce and a strict policy', async () => {
  const s = await serve()
  const { status, headers, text } = await call(s.at, '/')
  assert.equal(status, 200)
  for (const secret of [s.address.key, s.run, 'first-project', 'Mutex', top]) assert.ok(!text.includes(secret), secret)
  const nonce = /script-src 'nonce-([^']+)'/.exec(headers['content-security-policy'])[1]
  assert.match(headers['content-security-policy'], /^default-src 'none'/)
  assert.equal(headers['set-cookie'], undefined)
  assert.equal(text.split(`nonce="${nonce}"`).length, 3)
  assert.ok(!/__(NONCE|SHARED)__|innerHTML|^export /m.test(text))
  s.child.kill()
})

test('the key is made once, for this user alone, and sessions starting at once share it', async () => {
  const state = join(top, 'shared')
  const port = await freePort()
  const all = await Promise.all([1, 2, 3, 4].map(() => serve({ state, port, isRacing: true })))
  const dir = join(state, 'concept-wiki')
  // One that lost the address before it could say it gives no key.
  const keys = new Set(all.map(s => s.address?.key).filter(Boolean))
  assert.deepEqual([...keys], [await readFile(join(dir, 'key'), 'utf8')])
  assert.match([...keys][0], /^[\w-]{43}$/)
  assert.deepEqual((await readdir(dir)).filter(name => !/^\.?(holder|map)-|~/.test(name)), ['key'])
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  assert.equal((await stat(join(dir, 'key'))).mode & 0o777, 0o600)
  for (const { child } of all) child.kill()
})

test('a reset counts at once in a running server, which gives the new key', async () => {
  const s = await serve()
  const reset = spawn(process.execPath, [here('./reset.mjs')], { env: { ...process.env, XDG_STATE_HOME: s.state } })
  await new Promise(resolve => reset.on('exit', resolve))
  assert.equal((await s.call('/data')).status, 401)
  const { address } = await s.heard(one => one.address)
  assert.notEqual(address.key, s.address.key)
  assert.equal((await s.call('/data', { headers: { 'x-concepts-token': address.key } })).status, 200)
  s.child.kill()
})

test('only concepts in the graph with safe ids can be read, opened or asked', async () => {
  const s = await serve()
  const data = await s.call('/data')
  assert.deepEqual(JSON.parse(data.text).nodes.map(one => one.id), ['mutex', 'other', 'third', 'fourth'])
  assert.equal(JSON.parse(data.text).project, 'first-project')
  assert.ok(!data.text.includes('private-session') && !data.text.includes(top))
  const chat = await s.chat()
  assert.deepEqual(chat.turns, [
    { role: 'user', kind: 'chat', text: 'why?' },
    { role: 'assistant', kind: 'chat', text: 'A lock.' },
  ])
  // Turns the page has already are not sent again.
  assert.equal(JSON.parse((await s.call(`/chat?id=mutex&have=${chat.version}`)).text).turns, null)
  for (const id of ['nothing', '', '../../secret', '../mutex', 'constructor', 'mutex%00', 'bad']) {
    assert.equal((await s.call(`/chat?id=${encodeURIComponent(id)}`)).status, 404, id)
    assert.equal((await s.call(`/open?id=${encodeURIComponent(id)}`, { method: 'POST' })).status, 404, id)
    assert.equal((await s.post('/ask', { id, question: 'hm?' })).status, 404, id)
    if (id) assert.equal((await s.post('/new', { title: 'x', parent: id })).status, 404, id)
  }
  assert.equal((await s.post('/ask', { id: ['mutex'], question: 'hm?' })).status, 404)
  assert.equal((await s.post('/ask', { id: 'mutex', question: { a: 1 } })).status, 400)
  assert.equal((await s.post('/ask', { id: 'mutex', question: ' ' })).status, 400)
  assert.equal((await s.call('/ask', { method: 'POST', body: 'not json' })).status, 404)
  for (const title of ['', ' ', '../..', 5, 'x'.repeat(81)]) assert.equal((await s.post('/new', { title })).status, 400)
  for (const path of ['/ask', '/new']) {
    assert.equal((await s.post(path, { id: 'mutex', title: 'x', question: 'x'.repeat(17_000) })).status, 413)
    assert.equal((await s.post(path, { id: 'mutex', title: 'x', question: 'x'.repeat(3_000_000) })).status, 413)
  }
  assert.equal(s.said.length, 1)
  s.child.kill()
})

test('what is meant for another server is refused', async () => {
  const s = await serve()
  for (const run of ['', 'an-older-run']) {
    const headers = { 'x-concepts-run': run }
    assert.equal((await s.post('/ask', { id: 'mutex', question: 'hm?' }, headers)).status, 412)
    assert.equal((await s.post('/new', { title: 'x' }, headers)).status, 412)
    assert.equal((await s.post('/open?id=mutex', {}, headers)).status, 412)
    assert.equal((await s.call('/chat?id=mutex', { headers })).status, 412)
  }
  assert.equal(s.said.length, 1)
  s.child.kill()
})

test('a question goes out as one line, and the page hears how it went', async () => {
  const s = await serve()
  const state = async () => {
    const { state, reason, partial } = await s.chat()
    return [state, reason, partial]
  }
  const ask = question => s.post('/ask', { id: 'mutex', question })
  assert.equal((await ask('one\ntwo')).status, 202)
  assert.deepEqual((await s.heard(one => one.ask)).ask, { id: 'mutex', question: 'one\ntwo' })
  assert.deepEqual(await state(), ['asked', '', ''])
  assert.equal((await ask('again')).status, 409)
  s.child.stdin.write('not json\nnull\n')
  s.tell({ id: 'other', state: 'saved' })
  s.tell({ id: 'mutex', state: 'odd' })
  s.tell({ id: 'mutex', state: 'answering' })
  assert.deepEqual(await state(), ['answering', '', ''])
  s.tell({ id: 'mutex', state: 'answering', text: 'It is' })
  s.tell({ id: 'mutex', state: 'answering', text: 'It is a **lo' })
  assert.deepEqual(await state(), ['answering', '', 'It is a **lo'])
  s.tell({ id: 'mutex', state: 'failed', reason: 'over the limit' })
  assert.deepEqual(await state(), ['failed', 'over the limit', ''])
  assert.equal((await ask('again')).status, 202)
  s.tell({ id: 'mutex', state: 'saved', text: 'left over' })
  assert.deepEqual(await state(), ['saved', '', ''])
  assert.equal(await readFile(join(folder, 'nodes', 'mutex.md'), 'utf8'), NOTE)
  // One nobody takes up is given up on.
  assert.equal((await ask('anyone?')).status, 202)
  await sleep(10_200)
  assert.equal((await state())[0], 'failed')
  s.child.kill()
})

test('a concept is made by the session, and its question is under way at once', async () => {
  const s = await serve()
  const making = s.post('/new', { title: ' Read  lock ', quote: 'q', question: 'when?', parent: 'mutex' })
  const { make } = await s.heard(one => one.make)
  assert.deepEqual({ ...make, job: '' }, { job: '', title: 'Read lock', quote: 'q', question: 'when?', parent: 'mutex' })
  s.tell({ made: { job: 'another', id: 'other' } })
  s.tell({ made: { job: make.job, id: 'other', isAsking: true } })
  assert.deepEqual(JSON.parse((await making).text), { id: 'other' })
  assert.equal((await s.chat('other')).state, 'asked')

  const refused = s.post('/new', { title: 'x' })
  s.tell({ made: { job: (await s.heard(one => one.make)).make.job, reason: 'no room' } })
  assert.deepEqual([(await refused).status, (await refused).text], [503, 'no room'])

  // `other` is under way still; with two more, that is as many as may be.
  assert.equal((await s.post('/ask', { id: 'mutex', question: 'a' })).status, 202)
  assert.equal((await s.post('/ask', { id: 'third', question: 'b' })).status, 202)
  assert.equal((await s.post('/ask', { id: 'fourth', question: 'c' })).status, 429)
  assert.equal((await s.post('/new', { title: 'x' })).status, 429)
  s.tell({ id: 'mutex', state: 'saved' })
  await sleep(100)
  assert.equal((await s.post('/ask', { id: 'fourth', question: 'c' })).status, 202)
  s.child.kill()
})

test('a session claims the address, and the last holder takes it back when that ends', async () => {
  const one = await serve()
  const shared = { port: one.port, state: one.state, fake: one.fake }
  const two = await serve({ ...shared, dir: second })
  assert.equal(two.at, one.port)
  assert.equal(two.address.note, '')
  assert.equal((await one.heard(said => said.address === null)).address, null)
  const data = async () => JSON.parse((await two.call('/data')).text)
  assert.equal((await data()).project, 'second-project')
  // The page's old run and what was typed for it get nowhere.
  assert.equal((await two.post('/ask', { id: 'mutex', question: 'for the first' }, { 'x-concepts-run': one.run })).status, 412)

  // The one that waits can claim it too, over a third that only waits.
  const three = await serve({ ...shared, isWaiting: true })
  assert.equal(three.address, null)
  one.tell({ claim: true })
  assert.equal((await one.heard(said => said.address)).address.local, one.address.local)
  await two.heard(said => said.address === null)
  assert.equal((await data()).project, 'first-project')

  one.child.kill()
  const next = await Promise.race([two, three].map(s => s.heard(said => said.address)))
  assert.equal(next.address.local, one.address.local)
  two.child.kill()
  three.child.kill()
})

test('a claim is made over the control socket, which its files keep to the user', async () => {
  const one = await serve()
  const { port, state } = one
  const holder = `holder-${safeName(hostname())}`
  const [name] = await readdir(join(state, 'concept-wiki', holder))
  assert.deepEqual(await filesOf(state), [holder, join(holder, name), 'key', one.socket.split('/').at(-1)].sort())
  for (const [path, mode] of [['', 0o700], [holder, 0o700], [join(holder, name), 0o600], [one.socket.split('/').at(-1), 0o600]]) {
    assert.equal((await stat(join(state, 'concept-wiki', path))).mode & 0o777, mode, path)
  }
  // The port is no part of it: a session set to another one gets the socket too.
  const two = await serve({ state, dir: second })
  assert.notEqual(two.port, port)
  await one.heard(said => said.address === null)
  assert.equal(JSON.parse((await call(two.socket, '/data', { headers: { host: '127.0.0.1:4748', 'x-concepts-token': two.address.key } })).text).project, 'second-project')
  await assert.rejects(call(port, '/'))
  two.child.kill()
  one.child.kill()
})

test('with a stranger on the port the socket still serves, and the stranger is never asked', async () => {
  const stranger = await strangerAt()
  const { port } = stranger
  const s = await serve({ port })
  assert.notEqual(s.at, port)
  assert.match(s.address.note, new RegExp(`^Port ${port} is taken`))
  assert.equal(s.address.ssh, `ssh -L ${port}:${s.socket} ${hostname()}`)
  assert.equal(s.address.remote, `http://127.0.0.1:${port}/`)
  assert.equal(s.address.sshNote, '')
  const signed = { host: `127.0.0.1:${port}`, 'x-concepts-token': s.address.key }
  assert.equal((await call(s.socket, '/data', { headers: signed })).status, 200)
  assert.equal((await s.call('/data')).status, 200)
  assert.equal(stranger.asked, 0)
  // Freed, the port is taken after all, and the page at the other one stays.
  await stranger.close()
  const { address } = await s.heard(said => said.address)
  assert.deepEqual([address.local, address.note], [`http://127.0.0.1:${port}/`, ''])
  assert.equal((await call(port, '/data', { headers: signed })).status, 200)
  assert.equal((await s.call('/data')).status, 200)
  s.child.kill()
})

test('the socket asks for the key and a local Host, as the port does', async () => {
  const s = await serve()
  const status = async (path, headers) => (await call(s.socket, path, { headers: { host: '127.0.0.1:4748', ...headers } })).status
  const signed = { 'x-concepts-token': s.address.key, 'x-concepts-run': s.run }
  assert.equal(await status('/', {}), 200)
  for (const path of ['/data', '/chat?id=mutex']) {
    assert.equal(await status(path, signed), 200)
    assert.equal(await status(path, {}), 401)
    assert.equal(await status(path, { 'x-concepts-token': 'k'.repeat(43) }), 401)
    assert.equal(await status(path, { ...signed, host: 'evil.example' }), 403)
    assert.equal(await status(path, { ...signed, 'tailscale-funnel-request': '?1' }), 403)
  }
  assert.equal(await status('/chat?id=mutex', { ...signed, 'x-concepts-run': 'another' }), 412)
  s.child.kill()
})

test('nothing said on the port or the browser socket makes a holder let go', async () => {
  const s = await serve()
  const { socket } = s
  const say = (at, text) =>
    new Promise(resolve => {
      let got = ''
      const one = typeof at === 'string' ? connect(at) : connect(at, '127.0.0.1')
      one.on('data', piece => { got += piece }).on('close', () => resolve(got)).on('error', () => undefined)
      one.end(text)
    })
  const release = '{"release":true}\n'
  for (const at of [s.at, socket]) {
    assert.match(await say(at, release), /^HTTP\/1.1 400 /)
    const headers = { host: '127.0.0.1:4747', 'x-concepts-token': s.address.key, 'x-concepts-run': s.run }
    for (const path of ['/', '/release', '/holder']) {
      const { status, text } = await call(at, path, { method: 'POST', headers, body: release })
      assert.equal(status, 404)
      assert.ok(!text.includes('released'))
    }
  }
  // And HTTP gets nothing from the control socket, whatever follows its first line.
  const holder = join(s.state, 'concept-wiki', `holder-${safeName(hostname())}`)
  const control = join(holder, (await readdir(holder))[0])
  assert.equal(await say(control, `POST / HTTP/1.1\r\n\r\n${release}`), '')
  assert.equal(await say(control, `${'x'.repeat(5000)}\n${release}`), '')
  assert.equal(await say(control, '{"release":1}\n'), '')
  assert.equal((await s.call('/data')).status, 200)
  assert.equal(s.said.length, 1)
  s.child.kill()
})

test('a waiting session leaves a holder alone, and takes over from one that was killed', async () => {
  const one = await serve()
  const two = await serve({ port: one.port, state: one.state, dir: second, isWaiting: true })
  await sleep(2500)
  assert.deepEqual([one.said.length, two.said], [1, [{ address: null }]])
  await kill9(one.child)
  assert.equal((await filesOf(one.state)).length, 4)
  const { address } = await two.heard(said => said.address)
  assert.deepEqual([address.local, address.sshNote], [one.address.local, ''])
  const { text } = await call(two.socket, '/data', { headers: { host: 'localhost', 'x-concepts-token': address.key } })
  assert.equal(JSON.parse(text).project, 'second-project')
  assert.equal((await filesOf(one.state)).length, 4)
  two.child.kill()
})

test('a waiting session never asks a stranger, and gets the port once it is free', async () => {
  const stranger = await strangerAt()
  const s = await serve({ port: stranger.port, isWaiting: true })
  assert.equal(s.address, null)
  assert.match((await s.heard(said => said.address)).address.note, /is taken/)
  await sleep(2500)
  assert.deepEqual([stranger.asked, s.said.length], [0, 2])
  await stranger.close()
  assert.equal((await s.heard(said => said.address)).address.local, `http://127.0.0.1:${stranger.port}/`)
  s.child.kill()
})

test('a holder that is stopped is not dead: a claim gets a port of its own till it is', async () => {
  const one = await serve()
  one.child.kill('SIGSTOP')
  const two = await serve({ port: one.port, state: one.state, dir: second })
  assert.match(two.address.note, /doesn't answer/)
  assert.match(two.address.sshNote, /doesn't answer/)
  assert.equal(two.address.ssh, `ssh -L ${two.at}:127.0.0.1:${two.at} ${hostname()}`)
  assert.equal((await two.call('/data')).status, 200)
  await kill9(one.child)
  const { address } = await two.heard(said => said.address)
  assert.deepEqual([address.local, address.note, address.sshNote], [one.address.local, '', ''])
  two.child.kill()
})

test('of sessions that find a dead socket at once, one gets the address', async () => {
  const state = join(top, 'race')
  const shared = { state, port: await freePort() }
  const lastOf = s => s.said.findLast(one => 'address' in one).address
  const settled = async all => {
    for (let i = 0; i < 240; i++) {
      const [holder, ...more] = all.filter(s => lastOf(s))
      if (holder && !more.length) {
        // Long enough for a second one to turn up, or a socket to be lost.
        await sleep(500)
        assert.deepEqual(all.filter(s => lastOf(s)), [holder])
        assert.equal(lastOf(holder).note + lastOf(holder).sshNote, '')
        return holder
      }
      await sleep(50)
    }
    throw new Error('never one holder')
  }
  const answers = async s => {
    const headers = { host: 'localhost', 'x-concepts-token': lastOf(s).key }
    for (const at of [s.port, s.socket]) assert.equal((await call(at, '/data', { headers })).status, 200)
    assert.equal((await filesOf(state)).length, 4)
  }
  let holder = await serve(shared)
  for (const isWaiting of [false, true]) {
    await kill9(holder.child)
    const all = await Promise.all([1, 2, 3, 4].map(() => serve({ ...shared, isWaiting, isRacing: true })))
    holder = await settled(all)
    await answers(holder)
    // Those left find this one dead at about the same time too.
    await kill9(holder.child)
    const left = all.filter(s => s !== holder)
    holder = await settled(left)
    await answers(holder)
    for (const s of left) if (s !== holder) s.child.kill()
  }
  holder.child.kill()
})

/** Folder and places of a control socket, with a dead socket's file to copy. */
async function graveyard(name) {
  const folder = join(top, name)
  await mkdir(folder)
  const places = placesIn(folder, 'here')
  const dead = join(folder, 'dead')
  await kill9(await new Promise(resolve => {
    const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(${JSON.stringify(dead)}, () => console.log(1))`])
    child.stdout.once('data', () => resolve(child))
  }))
  await mkdir(places.holder)
  return { places, dead }
}

test('many takers of a dead control socket never both have it', async () => {
  const { places, dead } = await graveyard('many')
  for (let round = 0; round < 60; round++) {
    await mkdir(places.holder, { recursive: true })
    for (const name of ['a', 'b']) await link(dead, join(places.holder, name))
    const takers = Array.from({ length: 6 }, () => controlSocket(places, () => undefined))
    // Out of step by a little, so that they meet at every point.
    const took = await Promise.all(takers.map(async (one, i) => {
      for (let n = 0; n < (i * round) % 11; n++) await new Promise(setImmediate)
      return one.take()
    }))
    assert.equal(took.filter(Boolean).length, 1)
    const holder = takers[took.indexOf(true)]
    assert.equal(await holder.isInPlace(), true)
    // Another's end, in whatever state, leaves the holder be.
    for (const one of takers) if (one !== holder) one.close()
    assert.equal(await takers[0].take() && takers[0] !== holder, false)
    assert.equal(await holder.isInPlace(), true)
    holder.close()
  }
  assert.deepEqual(await readdir(places.folder), ['dead'])
})

test('what a killed session left on its way is cleared, but not what is under way', async () => {
  const { places, dead } = await graveyard('drafts')
  for (const name of ['old', 'new']) {
    await mkdir(join(places.folder, places.draft + name))
    await link(dead, join(places.folder, places.draft + name, name))
  }
  const longAgo = new Date(Date.now() - 120_000)
  await utimes(join(places.folder, `${places.draft}old`), longAgo, longAgo)
  const one = controlSocket(places, () => undefined)
  assert.equal(await one.take(), true)
  one.close()
  assert.deepEqual((await readdir(places.folder)).sort(), [`${places.draft}new`, 'dead'].sort())
})

test('processes that are killed with the control socket never both have it', async () => {
  const { places } = await graveyard('killed')
  const inside = join(places.folder, 'inside')
  // `inside` can be made only while no other process is between the two lines.
  const script = `
    import { rmSync, writeFileSync } from 'node:fs'
    import { setTimeout as sleep } from 'node:timers/promises'
    import { controlSocket } from ${JSON.stringify(new URL('./control.mjs', import.meta.url).href)}
    const one = controlSocket(${JSON.stringify(places)}, () => undefined)
    setTimeout(() => { throw new Error('never had it') }, 10_000)
    for (let left = 3; ;) {
      if (!(await one.take())) { await sleep(Math.random() * 4); continue }
      writeFileSync(inside, '', { flag: 'wx' })
      await sleep(Math.random() * 4)
      if (!(await one.isInPlace())) throw new Error('lost its socket')
      rmSync(inside)
      if (!--left) process.kill(process.pid, 'SIGKILL')
      one.close()
      await sleep(Math.random() * 4)
    }`.replaceAll('inside,', `${JSON.stringify(inside)},`).replace('rmSync(inside)', `rmSync(${JSON.stringify(inside)})`)
  const lane = async () => {
    for (let i = 0; i < 12; i++) {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script])
      children.add(child)
      let errors = ''
      child.stderr.on('data', piece => { errors += piece })
      const signal = await new Promise(resolve => child.on('close', (_, signal) => resolve(signal)))
      assert.deepEqual([signal, errors], ['SIGKILL', ''])
    }
  }
  await Promise.all([lane(), lane(), lane(), lane()])
})

test('machines that share a folder keep to their own sockets', async () => {
  const state = join(top, 'home')
  const one = await serve({ state, machine: 'one' })
  const two = await serve({ state, machine: 'two' })
  assert.notEqual(one.socket, two.socket)
  assert.equal((await one.call('/data')).status, 200)
  // Dead as far as this machine can tell, and still not its to touch.
  await kill9(two.child)
  const before = await filesOf(state)
  const next = await serve({ state, machine: 'one', port: one.port, dir: second })
  await one.heard(said => said.address === null)
  next.child.kill()
  await ends(next.child.pid)
  one.child.kill()
  await ends(one.child.pid)
  assert.deepEqual(await filesOf(state), before.filter(name => !name.includes('-one')))
  assert.equal((await filesOf(state)).length, 4)

  const names = ['a.b', 'a-b', 'a/b', 'a b', '../x', 'a'.repeat(40), 'a'.repeat(41), 'é', '']
  assert.equal(new Set(names.map(safeName)).size, names.length)
  for (const name of names) assert.match(safeName(name), /^[\w.-]{1,24}$/)
})

test('where there can be no socket the map is on the port, and says why', async () => {
  const state = join(top, 'x'.repeat(100))
  const s = await serve({ state })
  assert.equal(s.at, s.port)
  assert.equal(s.address.note, '')
  assert.match(s.address.sshNote, /too long/)
  assert.equal(s.address.ssh, `ssh -L ${s.port}:127.0.0.1:${s.port} ${hostname()}`)
  assert.equal((await s.call('/data')).status, 200)
  // The next one waits for the port, or gets one of its own when it asks.
  const two = await serve({ state, port: s.port, isWaiting: true })
  await sleep(300)
  assert.deepEqual(two.said, [{ address: null }])
  two.tell({ claim: true })
  assert.match((await two.heard(said => said.address)).address.note, /is taken/)
  assert.deepEqual(await filesOf(state), ['key'])
  s.child.kill()
  assert.equal((await two.heard(said => said.address)).address.local, s.address.local)
  two.child.kill()

  // Something else in its way, as good as a filesystem that has none.
  const odd = join(top, 'odd')
  await mkdir(join(odd, 'concept-wiki'), { recursive: true })
  await writeFile(join(odd, 'concept-wiki', `holder-${safeName(hostname())}`), '')
  const three = await serve({ state: odd })
  assert.match(three.address.sshNote, /can't be made in .* \(ENOTDIR\)/)
  assert.equal(three.at, three.port)
  three.child.kill()
})

test('a path at the limit works, and one past it is not tried', async () => {
  const folder = join(top, 'limit')
  await mkdir(folder)
  const long = size => join(folder, 'y'.repeat(size))
  let size = 1
  while (!placesIn(long(size + 1), 'here').why) size++
  const places = placesIn(long(size), 'here')
  await mkdir(places.folder)
  const one = controlSocket(places, () => undefined)
  assert.equal(await one.take(), true)
  assert.equal(await one.isInPlace(), true)
  one.close()
  assert.match(placesIn(long(size + 1), 'here').why, / 1 bytes too long/)
  // Counted in bytes, as the system does.
  assert.notEqual(placesIn(join(folder, 'é'.repeat(size - 1)), 'here').why, '')
})

test('the sockets come back when their folder is emptied', async () => {
  const s = await serve()
  await rm(join(s.state, 'concept-wiki'), { recursive: true })
  let status
  for (let i = 0; i < 100 && status !== 200; i++) {
    await sleep(100)
    status = (await call(s.socket, '/').catch(() => ({}))).status
  }
  assert.equal(status, 200)
  assert.equal((await call(s.port, '/')).status, 200)
  s.child.kill()
})

test('a port on another computer leads to the socket, as with ssh -L', async () => {
  const s = await serve()
  const relay = createRelay(near => {
    const far = connect(s.socket)
    near.pipe(far).pipe(near)
    for (const end of [near, far]) end.on('error', () => undefined)
  })
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve))
  const { port } = relay.address()
  const through = (path, more) =>
    call(port, path, { headers: { host: `127.0.0.1:${port}`, 'x-concepts-token': s.address.key, 'x-concepts-run': s.run }, ...more })
  assert.equal((await through('/')).status, 200)
  assert.equal(JSON.parse((await through('/data')).text).project, 'first-project')
  assert.equal((await through('/ask', { method: 'POST', body: JSON.stringify({ id: 'mutex', question: 'why?' }) })).status, 202)
  assert.deepEqual((await s.heard(one => one.ask)).ask, { id: 'mutex', question: 'why?' })
  relay.close()
  s.child.kill()
})

test('the ssh command holds up in a shell, whatever the path', async () => {
  const s = await serve({ state: join(top, "a b'c:d%e") })
  const child = spawn('sh', ['-c', s.address.ssh.replace(/^ssh/, `printf '%s\\n'`)])
  let text = ''
  child.stdout.on('data', piece => { text += piece })
  await new Promise(resolve => child.on('close', resolve))
  // ssh itself undoes the last two.
  const path = s.socket.replace(':', '\\:').replace('%', '%%')
  assert.deepEqual(text.trimEnd().split('\n'), ['-L', `${s.port}:${path}`, hostname()])
  s.child.kill()
})

test('the route is found, also when it is set up later, and only read', async () => {
  const s = await serve()
  assert.equal(s.address.tailnet, '')
  const from = async host => (await s.call('/data', { headers: { host } })).status
  assert.equal(await from(`${HOST}:8747`), 403)
  await writeFile(s.fake, JSON.stringify(status(s.port)))
  // Looked for a moment ago, so not yet again.
  assert.equal(await from(`${HOST}:8747`), 403)
  await sleep(5100)
  assert.equal(await from(`${HOST}:8747`), 200)
  assert.equal((await s.heard(said => said.address)).address.tailnet, `https://${HOST}:8747/`)
  for (const host of [HOST, `${HOST}:443`, `${HOST}:8748`, `x.${HOST}:8747`, `${HOST}:8747.evil.example`]) assert.equal(await from(host), 403, host)
  assert.equal((await s.call('/data', { headers: { host: `${HOST}:8747`, 'tailscale-funnel-request': '?1' } })).status, 403)
  assert.equal((await s.call('/holder?n=a', { headers: { host: `${HOST}:8747`, 'x-concepts-token': '' } })).status, 401)
  const ran = new Set((await readFile(`${s.fake}.log`, 'utf8')).trim().split('\n'))
  assert.deepEqual([...ran], ['serve status --json'])
  s.child.kill()
})

test('a route counts only when it leads to the map, and never with Funnel on', () => {
  const at = `${HOST}:8747`
  const urls = config => routesTo(config, 4747).map(route => route.url)
  assert.deepEqual(urls(status(4747)), [`https://${at}/`])
  assert.deepEqual(urls(status(4748)), [])
  assert.deepEqual(urls(status(4747, { AllowFunnel: { [at]: true } })), [])
  assert.deepEqual(urls({ Foreground: { a1: status(4747) } }), [`https://${at}/`])
  assert.deepEqual(urls({ ...status(4747), Foreground: { a1: { AllowFunnel: { [at]: true } } } }), [])
  const only = (name, handlers, TCP = {}) => urls({ TCP, Web: { [name]: { Handlers: handlers } } })
  assert.deepEqual(only(at, { '/map': { Proxy: 'http://127.0.0.1:4747' } }), [])
  assert.deepEqual(only(at, { '/': { Proxy: 'http://10.0.0.2:4747' } }), [])
  assert.deepEqual(only(at, { '/': { Text: 'hello' } }), [])
  assert.deepEqual(only('evil" x:8747', { '/': { Proxy: 'http://127.0.0.1:4747' } }), [])
  assert.deepEqual(only(`${HOST}:443`, { '/': { Proxy: 'http://localhost:4747/' } }), [`https://${HOST}/`])
  assert.deepEqual(only(`${HOST}:80`, { '/': { Proxy: 'http://127.0.0.1:4747' } }, { 80: { HTTP: true } }), [`http://${HOST}/`])
  for (const odd of [null, {}, { Web: null }, { Web: { [at]: null } }, 7]) assert.deepEqual(urls(odd), [])
})

test('the server ends with its session, however that ends, and leaves no socket', async () => {
  for (const end of [child => child.stdin.end(), child => child.kill('SIGTERM'), child => child.kill('SIGHUP'), child => child.stdout.destroy()]) {
    const s = await serve()
    assert.equal((await filesOf(s.state)).length, 4)
    end(s.child)
    // With nobody to hear it, it ends at the next thing it says.
    if (s.child.stdout.destroyed) s.tell({ claim: true })
    await ends(s.child.pid)
    assert.deepEqual(await filesOf(s.state), ['key'])
  }
  // The parent killed, and the server's input still open.
  const wrapped = await serve({ isWrapped: true })
  const pid = Number(wrapped.errors().trim())
  assert.equal(isAlive(pid), true)
  wrapped.child.kill('SIGKILL')
  await ends(pid)
  assert.deepEqual(await filesOf(wrapped.state), ['key'])
})

// Just enough of a document to see what was built.
const escape = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const doc = {
  createElement: tag => {
    const el = { tag, inside: [], on: {}, append: (...more) => el.inside.push(...more), addEventListener: (name, fn) => { el.on[name] = fn } }
    return el
  },
}
const html = one =>
  typeof one === 'string'
    ? escape(one)
    : `<${one.tag}${one.href ? ` href="${escape(one.href)}"` : ''}>${one.inside.map(html).join('')}</${one.tag}>`
const pressed = []
const draw = text =>
  renderMarkdown(text, doc, term => (slug(term) === 'mutex' ? { press: () => pressed.push(term) } : undefined)).map(html).join('')

test('Markdown becomes elements', () => {
  assert.equal(draw('# A *b*\n\none **two** `x < y`\nthree'), '<h3>A <em>b</em></h3><p>one <strong>two</strong> <code>x &#60; y</code>\nthree</p>')
  assert.equal(draw('- a\n  - b\n\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
  assert.equal(draw('1. a\n\n   ```js\n   x\n\n   y\n   ```\n2. b'), '<ol><li>a<pre><code>x\n\ny</code></pre></li><li>b</li></ol>')
  assert.equal(draw('```\n**a** [[Mutex]]\n'), '<pre><code>**a** [[Mutex]]\n</code></pre>')
  assert.equal(draw('> q\n\nsnake_case_name 2 * 3 * 4'), '<blockquote><p>q</p></blockquote><p>snake_case_name 2 * 3 * 4</p>')
  assert.equal(draw('see https://a.example/x.'), '<p>see <a href="https://a.example/x">https://a.example/x</a>.</p>')
  assert.equal(draw('[**a**](http://a.example)'), '<p><a href="http://a.example/"><strong>a</strong></a></p>')
})

test('only a known term is a button', () => {
  assert.equal(draw('[[Mutex|locks]] and [[Other]]'), '<p><button>locks</button> and Other</p>')
  const [p] = renderMarkdown('[[Mutex]]', doc, term => ({ press: () => pressed.push(term), isNew: true }))
  assert.equal(p.inside[0].className, 'term is-new')
  p.inside[0].on.click()
  assert.deepEqual(pressed, ['Mutex'])
})

test('hostile text stays text', () => {
  for (const text of ['<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '"><svg onload=alert(1)>']) {
    assert.equal(draw(text), `<p>${escape(text)}</p>`)
  }
  for (const address of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', '/ask']) {
    assert.ok(!draw(`[a](${address})`).includes('<a'), address)
  }
  assert.equal(draw('[<img onerror=x>](https://a.example/"onclick="x)'), '<p><a href="https://a.example/%22onclick=%22x">&#60;img onerror=x&#62;</a></p>')
})

test('text made to be slow or deep is drawn in good time', () => {
  const from = Date.now()
  for (const piece of ['*', '**a', '[', '[[', '`', '_a ', '> ', '- ', '[a](', '  - a\n', '\n> - ', 'https://a']) draw(piece.repeat(20_000))
  assert.ok(Date.now() - from < 10_000, `${Date.now() - from} ms`)
})

test('a reply cut off anywhere is drawn, and lets nothing through', () => {
  const whole = '# T\n\n1. a **b** [x](https://a.example)\n   ```js\n   <img src=x onerror=alert(1)>\n   ```\n> [y](javascript:alert(1)) <script>alert(1)</script> [[Mutex|m]] `c`\n\n- _z_'
  for (let i = 0; i <= whole.length; i++) {
    const got = draw(whole.slice(0, i))
    assert.ok(!/<(img|script)|javascript:[^<]*">/.test(got), got)
  }
})
