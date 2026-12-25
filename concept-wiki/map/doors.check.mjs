// Checks where the page is reached, and what is said of it: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { connect, createServer as createRelay } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { HOST, call, serve, strangerAt, top } from './check/world.mjs'
import { safeName } from './control.mjs'
import { routesTo } from './route.mjs'

// As the real one says it, with a site of the person's beside the map's.
const status = (port, more = {}) => ({
  TCP: { 443: { HTTPS: true }, 8747: { HTTPS: true } },
  Web: {
    [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } },
    [`${HOST}:8747`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } },
  },
  ...more,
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
  assert.equal((await call(s.socket, '/projects', { headers: signed })).status, 200)
  assert.equal((await s.call('/data')).status, 200)
  assert.equal(stranger.asked, 0)
  // Freed, the port is taken after all, and the page at the other one stays.
  await stranger.close()
  const { address } = await s.heard(said => said.address)
  assert.deepEqual([address.local, address.note], [`http://127.0.0.1:${port}/`, ''])
  assert.equal((await call(port, '/projects', { headers: signed })).status, 200)
  assert.equal((await s.call('/data')).status, 200)
  s.child.kill()
})

test('the socket asks for the key and a local Host, as the port does', async () => {
  const s = await serve()
  const status = async (path, headers) => (await call(s.socket, `${path}place=${s.place}`, { headers: { host: '127.0.0.1:4748', ...headers } })).status
  const signed = { 'x-concepts-token': s.address.key, 'x-concepts-run': s.run }
  assert.equal(await status('/?', {}), 200)
  for (const path of ['/data?', '/chat?id=mutex&']) {
    assert.equal(await status(path, signed), 200)
    assert.equal(await status(path, {}), 401)
    assert.equal(await status(path, { 'x-concepts-token': 'k'.repeat(43) }), 401)
    assert.equal(await status(path, { ...signed, host: 'evil.example' }), 403)
    assert.equal(await status(path, { ...signed, 'tailscale-funnel-request': '?1' }), 403)
  }
  const ask = headers => call(s.socket, `/ask?place=${s.place}`, { method: 'POST', body: '{}', headers: { host: '127.0.0.1:4748', ...signed, ...headers } })
  assert.equal((await ask({ 'x-concepts-run': 'another' })).status, 412)
  s.child.kill()
})

test('a session that starts by itself never asks a stranger, and gets the port once it is free', async () => {
  const stranger = await strangerAt()
  const s = await serve({ port: stranger.port, isWaiting: true })
  assert.match(s.address.note, /is taken/)
  await sleep(2500)
  assert.deepEqual([stranger.asked, s.said.length], [0, 1])
  await stranger.close()
  assert.equal((await s.heard(said => said.address)).address.local, `http://127.0.0.1:${stranger.port}/`)
  s.child.kill()
})

test('where there can be no socket the map is on the port, and says why', async () => {
  const state = join(top, 'x'.repeat(100))
  const s = await serve({ state })
  assert.equal(s.at, s.port)
  assert.equal(s.address.note, '')
  assert.match(s.address.sshNote, /too long/)
  assert.equal(s.address.ssh, `ssh -L ${s.port}:127.0.0.1:${s.port} ${hostname()}`)
  assert.equal((await s.call('/data')).status, 200)
  assert.deepEqual((await s.list()).map(one => [one.name, one.isOnline]), [['first-project', true]])
  // The next one waits for the port, or gets one of its own when it asks.
  const two = await serve({ state, port: s.port, isWaiting: true })
  await sleep(300)
  assert.deepEqual(two.said.map(one => one.address), [null])
  assert.match(two.said[0].note, /is taken/)
  two.tell({ claim: true })
  assert.match((await two.heard(said => said.address)).address.note, /is taken/)
  assert.deepEqual(await readdir(join(state, 'concept-wiki')), ['key'])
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
    call(port, `${path}?place=${s.place}`, { headers: { host: `127.0.0.1:${port}`, 'x-concepts-token': s.address.key, 'x-concepts-run': s.run }, ...more })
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

