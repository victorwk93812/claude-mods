// Checks the service, with a stand-in for systemctl: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { oldSession } from './check/old.mjs'
import { call, ends, filesOf, hubOf, isAlive, kill9, mapFolder, pids, readList, second, serve, service, shared, top, until } from './check/world.mjs'
import { icon, page } from './page.mjs'
import { version } from './version.mjs'

const serviceUp = at => until(async () => {
  const hub = await hubOf(at.state)
  return hub?.isService && hub.local && hub
}, 'the service')

test('the service takes over from a session and stays, and sessions join it before and after', async () => {
  const at = await shared()
  const one = await serve(at)
  const two = await serve({ ...at, dir: second })
  assert.equal(one.address.service, 'off')
  const kept = await service(['run', '--port', String(at.port)], { ...at, isKept: true })
  await serviceUp(at)
  for (const s of [one, two]) assert.equal((await s.heard(said => said.address)).address.service, 'on')
  assert.deepEqual((await one.list()).map(p => p.isOnline), [true, true])
  // Neither /concepts map nor a new session gets it back.
  one.tell({ claim: true })
  await one.heard(said => said.address)
  const three = await serve({ ...at, dir: second })
  assert.equal(three.address.service, 'on')
  assert.equal((await hubOf(at.state)).pid, kept.child.pid)
  assert.equal((await one.post('/ask', { id: 'mutex', question: 'why?' })).status, 202)
  assert.deepEqual((await one.heard(said => said.ask)).ask, { id: 'mutex', question: 'why?' })

  // A second one says so and ends, and the first goes on.
  const again = await service(['run', '--port', String(at.port)], at)
  assert.deepEqual([again.code, again.text], [3, 'The service is already running.\n'])
  assert.equal((await hubOf(at.state)).pid, kept.child.pid)

  // With no session left, everything can be read still.
  for (const s of [one, two, three]) await kill9(s.child)
  await until(async () => (await one.list()).every(p => !p.isOnline), 'all offline')
  assert.equal((await one.data()).nodes.length, 4)
  assert.equal((await one.post('/ask', { id: 'mutex', question: 'hm?' })).status, 409)
  // What it prints ends up in the journal.
  assert.ok(kept.text.includes(one.address.local) && !kept.text.includes(one.address.key), kept.text)

  // When it ends, a session has the page again.
  const four = await serve(at)
  kept.child.kill()
  assert.equal((await four.heard(said => said.address?.service === 'off')).address.local, one.address.local)
  four.child.kill()
  await ends(four.child.pid)
  assert.deepEqual(await filesOf(at.state), ['key'])
})

test('the service has a session of version 0.3.0 make way, and keeps the address', async () => {
  const at = await shared()
  const old = await oldSession(at.state)
  const kept = await service(['run', '--port', String(at.port)], { ...at, isKept: true })
  const { pid } = await serviceUp(at)
  assert.equal(pid, kept.child.pid)
  assert.equal(await old.claim(), false)
  assert.deepEqual([old.released, old.isHolder(), (await hubOf(at.state)).pid], [1, false, pid])
  old.close()
  kept.child.kill()
})

/** This version's files under another number. */
async function otherVersion(name, number) {
  const plugin = join(top, name)
  await cp(mapFolder, join(plugin, 'map'), { recursive: true })
  await mkdir(join(plugin, '.claude-plugin'))
  await writeFile(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: number }))
  return join(plugin, 'map')
}

test('a session is told when the service is of another version', async () => {
  const at = await shared()
  const kept = await service(['run', '--port', String(at.port)], { ...at, isKept: true, code: await otherVersion('next', '0.4.1') })
  await serviceUp(at)
  const s = await serve(at)
  assert.equal(s.address.service, 'other')
  assert.equal((await s.call('/data')).status, 200)
  s.child.kill()
  kept.child.kill()
})

const unitOf = at => `${at.state}-config/systemd/user/concept-wiki-map.service`
const ranOf = async at => (await readFile(`${at.fake}.systemctl`, 'utf8')).trim().split('\n')

test('install sets the service up from files of its own, again to update it, and uninstall undoes it', async () => {
  const at = await shared()
  const s = await serve(at)
  const code = await otherVersion('older', '0.3.9')
  const first = await service(['install', '--port', String(at.port)], { ...at, code })
  assert.equal(first.code, 0, first.text)
  const { pid, version: running } = await serviceUp(at)
  pids.add(pid)
  assert.equal(running, '0.3.9')
  assert.match(first.text, /Installed version 0\.3\.9/)
  assert.ok(first.text.includes(`It is running, at http://127.0.0.1:${at.port}/`), first.text)
  assert.match(first.text, /uninstall$/m)
  assert.ok(!first.text.includes(s.address.key))
  const home = join(at.state, 'concept-wiki', 'service')
  const unit = await readFile(unitOf(at), 'utf8')
  assert.ok(unit.includes(`ExecStart="${process.execPath}" "${home}/map/service.mjs" run --port ${at.port}\n`), unit)
  assert.ok(unit.includes(`Environment="XDG_STATE_HOME=${at.state}"\n`))
  assert.match(unit, /^Restart=on-failure$/m)
  assert.match(unit, /^NoNewPrivileges=yes$/m)
  assert.ok(!(await readdir(join(home, 'map'), { recursive: true })).some(name => name.includes('check')))
  // The copy has every part of the page: it serves the same one.
  const bare = ({ text }) => text.replace(/nonce="[^"]+"/g, '')
  const served = await call(at.port, '/')
  assert.equal(served.status, 200)
  assert.equal(bare(served), page.replaceAll('nonce="__NONCE__"', ''))
  assert.ok(bare(served).length > 50_000)
  assert.equal((await call(at.port, '/icon.svg')).text, icon)
  assert.equal((await s.heard(said => said.address?.service === 'other')).address.local, s.address.local)
  // The plugin's own folder can go.
  await rm(join(code, '..'), { recursive: true })

  const next = await service(['install', '--port', String(at.port)], at)
  assert.equal(next.code, 0, next.text)
  const hub = await serviceUp(at)
  pids.add(hub.pid)
  assert.deepEqual([hub.version, isAlive(pid)], [version, false])
  await s.heard(said => said.address?.service === 'on')
  assert.match((await service(['status'], at)).text, /Installed, and active[\s\S]*The service serves the page/)
  const commands = ['--user show --property=Version', '--user daemon-reload', '--user enable concept-wiki-map.service', '--user restart concept-wiki-map.service']
  assert.deepEqual(await ranOf(at), [...commands, ...commands, '--user is-active concept-wiki-map.service'])

  const gone = await service(['uninstall'], at)
  assert.match(gone.text, /removed/)
  await ends(hub.pid)
  await assert.rejects(stat(unitOf(at)))
  await assert.rejects(stat(home))
  assert.equal((await readList(at.state)).length, 1)
  assert.equal((await s.heard(said => said.address?.service === 'off')).address.key, s.address.key)
  assert.match((await service(['uninstall'], at)).text, /not installed/)
  assert.match((await service(['status'], at)).text, /Not installed[\s\S]*A session serves the page/)
  s.child.kill()
})

test('without systemd install changes nothing, and says what to run', async () => {
  const at = await shared()
  await writeFile(`${at.fake}.nobus`, '')
  const { code, text } = await service(['install'], at)
  assert.equal(code, 1)
  assert.match(text, /no systemd .*Failed to connect to bus[\s\S]*node \S+service\.mjs run/)
  await assert.rejects(stat(at.state))
  await assert.rejects(stat(unitOf(at)))
})

test('odd paths are written so that systemd reads them back, and odd ports are refused', async () => {
  const at = await shared()
  at.state = join(top, 'a "b" $c %d')
  await writeFile(`${at.fake}.still`, '')
  const { code, text } = await service(['install'], at)
  assert.equal(code, 0, text)
  assert.match(text, /doesn't answer yet/)
  const unit = await readFile(unitOf(at), 'utf8')
  assert.ok(unit.includes(`"${top}/a \\"b\\" $$c %%d/concept-wiki/service/map/service.mjs" run --port 4747\n`), unit)
  assert.ok(unit.includes(`Environment="XDG_STATE_HOME=${top}/a \\"b\\" $c %%d"\n`), unit)
  for (const args of [['install', '--port', '80'], ['run', '--port', 'x'], ['install', '--port', '70000'], [], ['constructor'], ['run', 'now'], ['run', '--odd']]) {
    const { code, text } = await service(args, at)
    assert.equal(code, 1, args.join(' '))
    assert.match(text, /The port has to be|^Use: /)
  }
})
