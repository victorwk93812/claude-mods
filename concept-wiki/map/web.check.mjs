// Checks what the browser is given and what it is refused: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { HOST, NOTE, call, filesOf, folder, mapFolder, second, serve, shared, top } from './check/world.mjs'

test('nothing of the project is served without the key, to a foreign Host, or through Funnel', async () => {
  const s = await serve()
  for (const path of ['/projects', '/data', '/chat?id=mutex']) {
    assert.equal((await s.call(path)).status, 200)
    for (const token of ['', 'wrong', 'k'.repeat(43)]) {
      assert.equal((await s.call(path, { headers: { 'x-concepts-token': token } })).status, 401)
    }
    assert.equal((await s.call(path, { headers: { host: 'evil.example' } })).status, 403)
    assert.equal((await s.call(path, { headers: { host: `${HOST}:8747` } })).status, 403)
    assert.equal((await s.call(path, { headers: { 'tailscale-funnel-request': '?1' } })).status, 403)
    assert.equal((await s.call(path, { headers: { host: 'localhost:4748' } })).status, 200)
  }
  for (const path of ['/ask', '/new', '/open', '/hide']) {
    assert.equal((await s.post(path, { isHidden: true }, { 'x-concepts-token': '' })).status, 401)
  }
  assert.equal((await s.list())[0].isHidden, false)
  assert.equal((await call(s.at, '/', { headers: { host: 'evil.example' } })).status, 403)
  s.child.kill()
})

test('the page needs no key and holds no data; it has one nonce and a strict policy', async () => {
  const s = await serve()
  const { status, headers, text } = await call(s.at, '/')
  assert.equal(status, 200)
  for (const secret of [s.address.key, s.run, s.place, 'first-project', 'Mutex', top]) assert.ok(!text.includes(secret), secret)
  const nonce = /script-src 'nonce-([^']+)'/.exec(headers['content-security-policy'])[1]
  assert.match(headers['content-security-policy'], /^default-src 'none'/)
  assert.equal(headers['set-cookie'], undefined)
  assert.equal(text.split(`nonce="${nonce}"`).length, 3)
  assert.ok(!/__(NONCE|SHARED)__|innerHTML|^export /m.test(text))
  s.child.kill()
})

test('the key is made once, for this user alone, and sessions starting at once share it', async () => {
  const at = await shared()
  const all = await Promise.all([1, 2, 3, 4].map(() => serve(at)))
  const dir = join(at.state, 'concept-wiki')
  const keys = new Set(all.map(s => s.address.key))
  assert.deepEqual([...keys], [await readFile(join(dir, 'key'), 'utf8')])
  assert.match([...keys][0], /^[\w-]{43}$/)
  assert.deepEqual((await filesOf(at.state)).filter(name => !/^\.?(holder|map)-|~/.test(name)), ['key'])
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  for (const name of (await readdir(dir)).filter(name => /^(key|projects-.*)$/.test(name))) {
    assert.equal((await stat(join(dir, name))).mode & 0o777, 0o600, name)
  }
  for (const { child } of all) child.kill()
})

test('a reset counts at once in a running server, which gives every session the new key', async () => {
  const at = await shared()
  const s = await serve(at)
  const two = await serve({ ...at, dir: second })
  const reset = spawn(process.execPath, [join(mapFolder, 'reset.mjs')], { env: { ...process.env, XDG_STATE_HOME: s.state } })
  await new Promise(resolve => reset.on('exit', resolve))
  assert.equal((await s.call('/data')).status, 401)
  for (const one of [s, two]) {
    const { address } = await one.heard(said => said.address?.key !== s.address.key)
    assert.equal((await s.call('/data', { headers: { 'x-concepts-token': address.key } })).status, 200)
  }
  two.child.kill()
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
  assert.deepEqual(s.orders(), [])
  s.child.kill()
})

test('what is meant for another session, or another project, is refused', async () => {
  const at = await shared()
  const s = await serve(at)
  const two = await serve({ ...at, dir: second })
  for (const run of ['', 'an-older-run', two.run]) {
    const headers = { 'x-concepts-run': run }
    assert.equal((await s.post('/ask', { id: 'mutex', question: 'hm?' }, headers)).status, 412)
    assert.equal((await s.post('/new', { title: 'x' }, headers)).status, 412)
    assert.equal((await s.post('/open?id=mutex', {}, headers)).status, 412)
  }
  await two.chat()
  assert.deepEqual([...s.orders(), ...two.orders()], [])
  two.child.kill()
  s.child.kill()
})

test('a project is named by its place alone: no path, name or other text gets anywhere', async () => {
  const s = await serve()
  const paths = ['', 'x', 'first-project', top, join(top, 'first-project'), folder, '../first-project', 'constructor', '__proto__', `${s.place}/`, ` ${s.place}`, s.place.slice(1), '%00', 'a'.repeat(16), 'x'.repeat(5000)]
  for (const to of paths) {
    for (const path of ['/data', '/chat?id=mutex']) assert.equal((await s.call(path, { to })).status, 404, to)
    for (const path of ['/ask', '/new', '/open?id=mutex', '/hide']) {
      assert.equal((await s.post(path, { id: 'mutex', title: 'x', question: 'hm?', isHidden: true, folder: top }, {}, to)).status, 404, to)
    }
  }
  // A folder in the body or the address is passed over.
  assert.equal((await s.post('/hide', { folder: top, isHidden: 'yes' })).status, 400)
  assert.equal((await s.post('/projects', { folder: top }, {}, undefined)).status, 404)
  assert.equal((await s.call(`/projects?folder=${encodeURIComponent(top)}`, { to: undefined })).status, 200)
  assert.deepEqual((await s.list()).map(one => one.name), ['first-project'])
  assert.equal(await readFile(join(folder, 'nodes', 'mutex.md'), 'utf8'), NOTE)
  assert.deepEqual(s.orders(), [])
  s.child.kill()
})
