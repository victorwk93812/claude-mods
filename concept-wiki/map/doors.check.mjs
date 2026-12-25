// Checks where the page is reached, and what is said of it: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { connect, createServer as createRelay } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

import { HOST, call, mapFolder, sayTo, second, serve, shared, strangerAt, top, until } from './check/world.mjs'
import { safeName } from './control.mjs'
import { portFor, routesTo } from './route.mjs'

const run = promisify(execFile)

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
  assert.equal(s.address.ssh, `ssh -L 4748:${s.socket} ${hostname()}`)
  assert.equal(s.address.config, `Host ${hostname()}\n  LocalForward 4748 ${s.socket}`)
  assert.equal(s.address.remote, 'http://127.0.0.1:4748/')
  assert.equal(s.address.sshNote, '')
  const signed = { host: `127.0.0.1:${port}`, 'x-concepts-token': s.address.key }
  assert.equal((await call(s.socket, '/projects', { headers: signed })).status, 200)
  assert.equal((await s.call('/data')).status, 200)
  assert.equal(stranger.asked, 0)
  // Freed, the port is taken after all, and the page at the other one stays.
  await stranger.close()
  const { address } = await s.heard(said => said.address && !said.address.note)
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
  assert.equal(s.address.ssh, `ssh -L 4748:127.0.0.1:${s.port} ${hostname()}`)
  assert.deepEqual([s.address.config, s.address.far], ['', 'unknown'])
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

test('a port that SSH leads here from is noted, signed in or not, and said once', async () => {
  const at = await shared()
  const s = await serve(at)
  const file = join(at.state, 'concept-wiki', `far-${safeName(hostname())}.json`)
  const said = () => s.said.filter(one => one.address).map(({ address }) => [address.far, address.remote])
  const never = ['never', 'http://127.0.0.1:4748/']
  assert.deepEqual(said(), [never])
  const from = (host, way = s.socket) => call(way, '/projects', { headers: { host } }).then(({ status }) => status)
  // Neither the port here nor any other name says anything of SSH.
  assert.equal(await from('127.0.0.1:4799', s.at), 401)
  for (const host of ['evil.example:4799', '127.0.0.1', '127.0.0.1:0', '127.0.0.1:99999']) await from(host)
  assert.deepEqual(said(), [never])
  assert.equal(await from('127.0.0.1:4790'), 401)
  await until(() => said().length === 2, 'the port')
  assert.deepEqual(said()[1], ['now', 'http://127.0.0.1:4790/'])
  const { address } = s.said.at(-1)
  assert.equal(address.ssh, `ssh -L 4790:${s.socket} ${hostname()}`)
  assert.equal(address.config, `Host ${hostname()}\n  LocalForward 4790 ${s.socket}`)
  assert.equal(address.relayServe, 'sudo tailscale serve --bg --https=8790 http://127.0.0.1:4790')
  // More of them are no news, nor is a second computer while the first is there.
  for (const host of ['127.0.0.1:4790', 'localhost:4790', '127.0.0.1:4791']) await from(host)
  await sleep(300)
  assert.equal(said().length, 2)
  const held = JSON.parse(await until(() => readFile(file, 'utf8').catch(() => ''), 'the file'))
  assert.deepEqual([Object.keys(held), held.port, Date.now() - held.seen < 5000], [['port', 'seen'], 4790, true])
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  // A member hears it as it comes in, and the next hub recalls it.
  const two = await serve({ ...at, dir: second })
  assert.equal(two.address.far, 'now')
  s.child.kill()
  const { address: after } = await two.heard(one => one.address?.far === 'before')
  assert.deepEqual([after.remote, after.seen], ['http://127.0.0.1:4790/', held.seen])
  // By then the other computer may be the one that is there.
  await from('127.0.0.1:4791', two.socket)
  assert.equal((await two.heard(one => one.address?.far === 'now')).address.remote, 'http://127.0.0.1:4791/')
  two.child.kill()
})

test('a computer may hand the page on to its tailnet, by the socket alone', async () => {
  const at = await shared()
  const s = await serve(at)
  const name = 'computer.example.ts.net:8748'
  const signed = { 'x-concepts-token': s.address.key, 'x-concepts-run': s.run }
  const from = async (host, headers = {}, way = s.socket) => (await call(way, `/data?place=${s.place}`, { headers: { host, ...headers } })).status
  const last = () => {
    const { relay, relayUse, isRelayMine, far } = s.said.at(-1).address
    return [relay, relayUse, isRelayMine, far]
  }
  // Refused: at the port, with Funnel, and any other name, however like it.
  assert.equal(await from(name, signed, s.at), 403)
  assert.equal(await from(name, { ...signed, 'tailscale-funnel-request': '?1' }), 403)
  for (const host of [
    'x.ts.net.evil.com', 'a.b.ts.net.evil.com', 'evilts.net', 'a.evilts.net', 'a.b.evilts.net', 'ts.net', 'b.ts.net', 'x.a.b.ts.net', '.b.ts.net', 'a..ts.net',
    'a.b.ts.net.', 'a.b.ts.net:', 'a.b.ts.net:0', 'a.b.ts.net:65536', 'a.b.ts.net:87 48', 'a.b.ts.net:8748:1', 'a.b.ts.net@evil.com', 'evil.com/a.b.ts.net', 'evil.com#a.b.ts.net',
    '-a.b.ts.net', 'a_b.c.ts.net', 'A.B.ts.net', 'a.b.tsxnet', `${'a'.repeat(64)}.b.ts.net`,
  ]) assert.equal(await from(host, signed), 403, host)
  // Two names, in either order and at either door.
  for (const way of [s.socket, s.at]) {
    for (const pair of [[name, 'evil.com'], ['evil.com', name], ['127.0.0.1:4748', name], [name, name]]) {
      const said = await sayTo(way, `GET / HTTP/1.1\r\nHost: ${pair[0]}\r\nHost: ${pair[1]}\r\nConnection: close\r\n\r\n`)
      assert.match(said, /^HTTP\/1.1 40[03] /, pair.join())
    }
  }
  assert.deepEqual(last(), ['', 'never', false, 'never'])

  // Without the key it gets the bare program, and its name is only a claim.
  const soon = wanted => until(() => JSON.stringify(last()) === JSON.stringify(wanted), JSON.stringify(wanted))
  assert.equal(await from('other.example.ts.net:8748'), 401)
  assert.equal((await call(s.socket, '/', { headers: { host: name } })).status, 200)
  await soon(['https://other.example.ts.net:8748/', 'now', false, 'never'])
  assert.equal(await from(name, { 'x-concepts-token': 'k'.repeat(43) }), 401)
  await sleep(100)
  assert.deepEqual(last(), ['https://other.example.ts.net:8748/', 'now', false, 'never'])
  // With it, it is the person's own, and no claim takes its place.
  assert.equal(await from(name, signed), 200)
  const mine = [`https://${name}/`, 'now', true, 'never']
  await soon(mine)
  const count = s.said.length
  for (const [host, headers] of [['other.example.ts.net:8748', {}], ['other.example.ts.net:8748', signed], [name, {}], [name, signed]]) await from(host, headers)
  await sleep(100)
  assert.deepEqual([last(), s.said.length], [mine, count])
  // It is told to members, and in no file.
  const two = await serve({ ...at, dir: second })
  assert.equal(two.address.relay, `https://${name}/`)
  for (const file of await readdir(join(at.state, 'concept-wiki'), { recursive: true, withFileTypes: true })) {
    if (file.isFile()) assert.ok(!(await readFile(join(file.parentPath, file.name), 'utf8')).includes('example.ts.net'), file.name)
  }
  // The key may have got out, and the name with it.
  await run(process.execPath, [join(mapFolder, 'reset.mjs')], { env: { ...process.env, XDG_STATE_HOME: at.state } })
  await soon(['', 'never', false, 'never'])
  assert.notEqual(s.said.at(-1).address.key, s.address.key)
  assert.equal(await from('computer.example.ts.net', signed), 401)
  await soon(['https://computer.example.ts.net/', 'now', false, 'never'])
  two.child.kill()
  s.child.kill()
})

test('a port is in use until it has not been asked at for a while, and a broken file is no trouble', async () => {
  const state = join(top, 'lapse')
  const path = join(state, 'concept-wiki', 'far-here.json')
  await mkdir(join(state, 'concept-wiki'), { recursive: true })
  const script = `
    import { farSide } from ${JSON.stringify(new URL('./far.mjs', import.meta.url).href)}
    import { writeFileSync, readFileSync } from 'node:fs'
    import { setTimeout as sleep } from 'node:timers/promises'
    const path = ${JSON.stringify(path)}
    const out = []
    const make = () => farSide({ path, lasts: 300, onChange: () => out.push(one.now().far + ' ' + one.now().relayUse) })
    for (const text of ['', 'null', '{"port":"x"}', '{"port":-1}', '{"port":70000,"seen":"y"}']) {
      writeFileSync(path, text)
      const odd = make()
      await odd.load()
      out.push(odd.now().far + odd.now().port + odd.now().seen)
    }
    const one = make()
    // Asked at again and again it stays; left alone it ends once.
    for (let i = 0; i < 6; i++) { one.see('localhost:4748', false); await sleep(100) }
    out.push('left alone')
    await sleep(700)
    one.see('a.b.ts.net:8748', true)
    await sleep(500)
    // No longer there, it still gives way to nobody without the key.
    one.see('c.d.ts.net', false)
    out.push(one.now().relay)
    one.see('c.d.ts.net:443', true)
    out.push(one.now().relay)
    const next = make()
    await next.load()
    out.push(next.now().far, next.now().port === 4748, next.now().seen === one.now().seen, next.now().relay)
    // Once closed it writes no more.
    writeFileSync(path, 'another hub')
    one.close()
    one.see('localhost:4750', true)
    await sleep(100)
    out.push(readFileSync(path, 'utf8'))
    console.log(JSON.stringify(out))`
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, XDG_STATE_HOME: state }, timeout: 10_000 })
  assert.deepEqual(JSON.parse(stdout), [
    ...Array(5).fill('never00'), 'now never', 'left alone', 'before never', 'before now', 'before before',
    'https://a.b.ts.net:8748/', 'before now', 'https://c.d.ts.net/', 'before', true, true, '', 'another hub',
  ])
})

test('the ssh command holds up in a shell, whatever the path', async () => {
  const s = await serve({ state: join(top, "a b'c:d%e") })
  const child = spawn('sh', ['-c', s.address.ssh.replace(/^ssh/, `printf '%s\\n'`)])
  let text = ''
  child.stdout.on('data', piece => { text += piece })
  await new Promise(resolve => child.on('close', resolve))
  // ssh itself undoes the last two.
  const path = s.socket.replace(':', '\\:').replace('%', '%%')
  assert.deepEqual(text.trimEnd().split('\n'), ['-L', `4748:${path}`, hostname()])
  // The lines for a config file hold up in ssh as well: -G says what it makes of them.
  const file = join(top, 'config')
  await writeFile(file, s.address.config)
  const { stdout } = await run('ssh', ['-G', '-F', file, hostname()])
  assert.equal(/^localforward .*$/m.exec(stdout)?.[0], `localforward 4748 ${s.socket}`)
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
  assert.deepEqual([...ran].sort(), ['serve status --json', 'status --peers=false --json'])
  s.child.kill()
})

test('what Tailscale lacks is told apart, with a command that harms no other route', async () => {
  const s = await serve()
  const asked = async config => {
    await writeFile(s.fake, JSON.stringify(config))
    const { length } = s.said
    s.tell({ claim: true })
    await until(() => s.said.length > length, 'the address')
    const { tailscale, tailnet, serve: command } = s.said.at(-1).address
    return [tailscale, tailnet, command]
  }
  const command = at => `sudo tailscale serve --bg --https=${at} http://127.0.0.1:${s.port}`
  assert.deepEqual([s.address.tailscale, s.address.serve], ['off', ''])
  assert.deepEqual(await asked({ BackendState: 'Running' }), ['none', '', command(8747)])
  // One of the person's own is at the usual port.
  assert.deepEqual(await asked(status(s.port + 1)), ['none', '', command(8748)])
  assert.deepEqual(await asked(status(s.port)), ['on', `https://${HOST}:8747/`, ''])
  assert.deepEqual(await asked(status(s.port, { BackendState: 'Stopped' })), ['off', '', ''])
  // Serving there anew is what closes it to the internet.
  assert.deepEqual(await asked(status(s.port, { AllowFunnel: { [`${HOST}:8747`]: true } })), ['public', '', command(8747)])
  s.child.kill()

  // To a port that is only for now a route would soon lead nowhere.
  const stranger = await strangerAt()
  const two = await serve({ port: stranger.port, fake: s.fake })
  await writeFile(s.fake, '{}')
  two.tell({ claim: true })
  const { address } = await two.heard(one => one.address?.tailscale === 'none')
  assert.equal(address.serve, '')
  await stranger.close()
  two.child.kill()
})

test('a port for a route is one that nothing else is at', () => {
  assert.equal(portFor({}, 4747), 8747)
  assert.equal(portFor(null, 4747), 8747)
  assert.equal(portFor({ TCP: { 8747: {} }, Foreground: { a: { Web: { [`${HOST}:8748`]: {} } } } }, 4747), 8749)
  assert.equal(portFor(status(4747, { AllowFunnel: { [`${HOST}:8747`]: true } }), 4747), 8747)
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

