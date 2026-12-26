// Checks the links that sign one browser in, once: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { HOST, call, controlOf, holderOf, hubOf, kill9, mapFolder, sayTo, second, serve, service, shared, top, until } from './check/world.mjs'

/** Swaps a code for the key, as the page does. */
const swap = (at, code, { host = '127.0.0.1:4748', method = 'POST', ...headers } = {}) => call(at, '/once', { method, headers: { host, 'x-concepts-once': code, ...headers } })
const isKeyOf = (s, { status, text }) => status === 200 && text === s.address.key
const reset = state => new Promise(resolve => spawn(process.execPath, [join(mapFolder, 'reset.mjs')], { env: { ...process.env, XDG_STATE_HOME: state } }).on('exit', resolve))

test('a code gets the key once, and nothing but the exchange spends it', async () => {
  const s = await serve()
  const code = await s.once()
  assert.match(code, /^[0-9a-f]{32}$/)
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT']) assert.equal((await swap(s.at, code, { method })).status, 401)
  for (const path of [`/?once=${code}`, `/once?code=${code}`, `/once?once=${code}`]) await call(s.at, path)
  assert.equal((await call(s.at, `/once?once=${code}`, { method: 'POST', body: code })).status, 401)
  assert.equal((await call(s.at, `/#once=${code}`)).status, 200)
  // It is no key, and with a good key by its side it still counts.
  assert.equal((await s.call('/projects', { headers: { 'x-concepts-token': code } })).status, 401)
  const got = await swap(s.at, code)
  assert.ok(isKeyOf(s, got), got.text)
  assert.equal(got.headers['cache-control'], 'no-store')
  assert.deepEqual(Object.keys(got.headers).filter(name => /^access-control|cookie/.test(name)), [])
  const again = await swap(s.at, code)
  assert.deepEqual([again.status, again.headers['cache-control'], again.text.includes(s.address.key)], [401, 'no-store', false])
  s.child.kill()
})

test('of two browsers at the same moment one gets the key', async () => {
  const s = await serve()
  for (let i = 0; i < 5; i++) {
    const code = await s.once()
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => swap(i % 2 ? s.at : s.socket, code)))
    assert.deepEqual(all.map(one => one.status).sort(), [200, ...Array(7).fill(401)])
    assert.equal(all.filter(one => one.text.includes(s.address.key)).length, 1)
  }
  s.child.kill()
})

test('a code that is wrong, late, or from before a reset gets nothing', async () => {
  const s = await serve()
  const code = await s.once()
  for (const wrong of ['', 'x', '0'.repeat(32), code.slice(1), `${code}0`, `0${code.slice(1)}0`, `${code}, ${code}`, s.address.key]) {
    assert.equal((await swap(s.at, wrong)).status, 401, wrong)
  }
  assert.equal((await call(s.at, '/once', { method: 'POST' })).status, 401)
  assert.ok(isKeyOf(s, await swap(s.at, code)))

  const late = await s.once()
  s.child.kill('SIGUSR2')
  await sleep(200)
  assert.equal((await swap(s.at, late)).status, 401)
  const next = await s.once()
  assert.ok(isKeyOf(s, await swap(s.at, next)))

  // At once, and not when the hub finds the new key by itself.
  const before = await s.once()
  await reset(s.state)
  assert.equal((await swap(s.at, before)).status, 401)
  const after = await s.once()
  const { status, text } = await swap(s.at, after)
  assert.deepEqual([status, text], [200, await readFile(join(s.state, 'concept-wiki', 'key'), 'utf8')])
  assert.notEqual(text, s.address.key)
  s.child.kill()
})

test('what guards the page guards the exchange, and a refused one spends no code', async () => {
  const s = await serve()
  const code = await s.once()
  for (const way of [s.at, s.socket]) {
    for (const host of ['evil.example', '127.0.0.1.evil.example', `${HOST}.evil.example:8747`]) assert.equal((await swap(way, code, { host })).status, 403, host)
    assert.equal((await swap(way, code, { 'tailscale-funnel-request': '?1' })).status, 403)
    assert.match(await sayTo(way, `POST /once HTTP/1.1\r\nHost: localhost\r\nHost: evil.example\r\nX-Concepts-Once: ${code}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`), /^HTTP\/1.1 40[03] /)
  }
  assert.equal((await swap(s.at, code, { host: `${HOST}:8747` })).status, 403)
  // By the socket the person's own computer may hand it on. Its name is theirs once the key comes with it.
  const host = 'computer.example.ts.net:8748'
  assert.ok(isKeyOf(s, await swap(s.socket, code, { host })))
  const mine = () => s.said.findLast(one => one.address).address.isRelayMine
  await until(() => s.said.findLast(one => one.address).address.relay, 'the name')
  assert.equal(mine(), false)
  await call(s.socket, '/projects', { headers: { host, 'x-concepts-token': s.address.key } })
  await until(mine, 'the word that it is theirs')
  s.child.kill()
})

test('a code goes to the session that asks, is in no file or log, and ends with the hub', async () => {
  const at = await shared()
  const kept = await service(['run', '--port', String(at.port)], { ...at, isKept: true })
  await until(async () => (await hubOf(at.state))?.local, 'the service')
  const one = await serve(at)
  const two = await serve({ ...at, dir: second })
  const [first, ...codes] = [await one.once(), await two.once(), await one.once(), await two.once(), await one.once()]
  const isIn = text => [first, ...codes].some(code => text.includes(code))
  assert.equal(new Set([first, ...codes]).size, 5)
  one.tell({ claim: true })
  await one.heard(said => said.address)
  for (const s of [one, two]) {
    assert.ok(!isIn(JSON.stringify(s.said.filter(line => !('once' in line)))))
    assert.ok(!isIn(kept.text + s.errors()))
  }
  assert.deepEqual([one, two].map(s => s.said.filter(line => 'once' in line).length), [3, 2])
  for (const file of await readdir(join(at.state, 'concept-wiki'), { recursive: true, withFileTypes: true })) {
    if (file.isFile()) assert.ok(!isIn(await readFile(join(file.parentPath, file.name), 'utf8')), file.name)
  }
  // Only the last four count.
  assert.equal((await swap(one.at, first)).status, 401)
  assert.ok(isKeyOf(one, await swap(one.at, codes[0])))
  await kill9(kept.child)
  await until(() => holderOf([one, two]), 'another hub')
  await until(() => swap(one.socket, codes[1]).then(({ status }) => status === 401, () => false), 'its answer')
  // The next hub makes codes too, for itself and for the one that joined it.
  for (const s of [one, two]) assert.ok(isKeyOf(s, await swap(one.socket, await s.once())))
  for (const s of [one, two]) s.child.kill()
})

test('a session of version 0.5.0 joins as ever, and a stranger to the control socket gets no code', async () => {
  const s = await serve()
  // What it says first is all that one hears who hasn't joined.
  assert.equal(await sayTo(await controlOf(s.state), '{"once":true}\n'), '')
  const join = { protocol: 1, version: '0.5.0', folder: top, run: 'r'.repeat(16), since: 1, front: 0, can: ['stop', 'unclear'] }
  const said = (await sayTo(await controlOf(s.state), `${JSON.stringify({ join })}\n`)).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual([said[0].joined.protocol, said[0].joined.can, Object.keys(said[1])], [1, ['once'], ['address']])
  s.child.kill()
})

test('where there can be no socket, the session has codes of its own', async () => {
  const s = await serve({ state: join(top, 'y'.repeat(100)) })
  assert.match(s.address.sshNote, /too long/)
  assert.ok(isKeyOf(s, await swap(s.at, await s.once())))
  s.child.kill()
})
