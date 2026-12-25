// Checks the map's server and its Markdown: node --test map/*.check.mjs
// Tailscale is a stand-in script here, and the key is in a folder of its own:
// the real ones are never touched, nor is the usual port.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { proofOf } from './key.mjs'
import { routesTo } from './route.mjs'
import { renderMarkdown, slug } from './text.mjs'

const here = name => fileURLToPath(new URL(name, import.meta.url))
const HOST = 'machine.example.ts.net'
const top = await mkdtemp(join(tmpdir(), 'concept-map-'))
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

function call(port, path, { method = 'GET', headers = {}, body } = {}) {
  // Plain http, as fetch won't set a Host.
  return new Promise((resolve, reject) => {
    const sending = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, reply => {
      let text = ''
      reply.on('data', piece => { text += piece }).on('end', () => resolve({ status: reply.statusCode, headers: reply.headers, text }))
    })
    sending.on('error', reject)
    sending.end(body)
  })
}

let count = 0
/** A map's server, as a session runs it. `state` holds the key, `fake` what Tailscale says. */
async function serve({ dir = folder, port, state = join(top, `state-${count++}`), fake = join(top, `fake-${count++}`), isWaiting = false, isWrapped = false } = {}) {
  port ??= await freePort()
  const argv = [process.execPath, here('./server.mjs'), dir, String(port), ...(isWaiting ? ['--wait'] : [])]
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
  const s = { child, said, heard, tell, port, state, fake, errors: () => errors }
  const { address } = await heard(one => 'address' in one)
  s.address = address
  if (!address) return s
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
  const state = join(top, 'shared-state')
  const all = await Promise.all([1, 2, 3, 4].map(() => serve({ state })))
  assert.equal(new Set(all.map(s => s.address.key)).size, 1)
  assert.match(all[0].address.key, /^[\w-]{43}$/)
  const dir = join(state, 'concept-wiki')
  assert.deepEqual(await readdir(dir), ['key'])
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

test('the port of a stranger is left alone, and the stranger never gets the key', async () => {
  const state = join(top, 'stranger-state')
  const other = await serve({ state })
  const { key } = other.address
  const port = await freePort()
  const got = []
  // It answers as cleverly as it can: by passing the challenge on to a real map.
  const stranger = createServer((request, response) => {
    let body = ''
    request.on('data', piece => { body += piece }).on('end', async () => {
      got.push([request.method, request.url, JSON.stringify(request.headers), body].join(' '))
      const { status, text } = await call(other.at, request.url, { method: request.method, headers: { ...request.headers, host: `127.0.0.1:${other.at}` } })
      response.writeHead(status).end(text)
    })
  })
  await new Promise(resolve => stranger.listen(port, '127.0.0.1', resolve))
  const s = await serve({ port, state })
  assert.notEqual(s.at, port)
  assert.match(s.address.note, new RegExp(`Port ${port} is taken`))
  assert.equal((await s.call('/data')).status, 200)
  assert.equal(got.length, 1)
  assert.match(got[0], /^GET \/holder\?n=/)
  assert.ok(!got.join().includes(key))
  assert.equal((await other.call('/data')).status, 200)
  // Freed, the port can be claimed after all.
  await new Promise(resolve => stranger.close(resolve))
  s.tell({ claim: true })
  assert.deepEqual((await s.heard(said => said.address)).address.local, `http://127.0.0.1:${port}/`)
  s.child.kill()
  other.child.kill()
})

test('a silent or endless stranger does not hold a session up', async () => {
  for (const act of [() => {}, (_, response) => { response.write('x'.repeat(5000)) }, (_, response) => response.end('null')]) {
    const stranger = createServer(act)
    await new Promise(resolve => stranger.listen(0, '127.0.0.1', resolve))
    const s = await serve({ port: stranger.address().port })
    assert.match(s.address.note, /is taken/)
    s.child.kill()
    stranger.closeAllConnections()
    stranger.close()
  }
})

test('nobody without the key can make a holder let go', async () => {
  const s = await serve()
  const { challenge } = JSON.parse((await call(s.at, '/holder?n=a')).text)
  const release = proof => call(s.at, '/release', { method: 'POST', headers: { 'x-concepts-proof': proof } })
  assert.equal((await release('')).status, 403)
  assert.equal((await release(proofOf('guess', 'release', s.at, challenge))).status, 403)
  assert.equal((await release(proofOf(s.address.key, 'holder', s.at, challenge))).status, 403)
  assert.equal((await call(s.at, `/holder?n=${'a'.repeat(65)}`)).status, 401)
  assert.equal((await s.call('/data')).status, 200)
  s.child.kill()
})

test('a waiting session is quiet until the port is free', async () => {
  const stranger = createServer((_, response) => response.end())
  await new Promise(resolve => stranger.listen(0, '127.0.0.1', resolve))
  const { port } = stranger.address()
  let asked = 0
  stranger.on('request', () => asked++)
  const s = await serve({ port, isWaiting: true })
  assert.equal(s.address, null)
  await sleep(2500)
  assert.equal(asked, 0)
  assert.equal(s.said.length, 1)
  await new Promise(resolve => stranger.close(resolve))
  assert.equal((await s.heard(said => said.address)).address.local, `http://127.0.0.1:${port}/`)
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

test('the server ends with its session, however that ends', async () => {
  const s = await serve()
  s.child.stdin.end()
  await ends(s.child.pid)
  // The parent killed, and the server's input still open.
  const wrapped = await serve({ isWrapped: true })
  const pid = Number(wrapped.errors().trim())
  assert.equal(isAlive(pid), true)
  wrapped.child.kill('SIGKILL')
  await ends(pid)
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
