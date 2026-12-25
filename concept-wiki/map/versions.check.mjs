// Checks how sessions of different versions get along: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { oddHub, oldSession } from './check/old.mjs'
import { controlOf, ends, hubOf, sayTo, second, serve, shared } from './check/world.mjs'
import { version } from './version.mjs'

test('a session of version 0.3.0 is left alone, until /concepts map asks it to make way', async () => {
  const at = await shared()
  const old = await oldSession(at.state)
  const quiet = await serve({ ...at, isWaiting: true })
  assert.match(quiet.said[0].note, /older version/)
  await sleep(2500)
  assert.deepEqual([old.released, quiet.said.length], [0, 1])
  const two = await serve({ ...at, dir: second })
  assert.equal(two.address.note, '')
  await quiet.heard(said => said.address)
  // It wants the address back by itself, and then by its own /concepts map. Neither moves the hub.
  const { pid } = await hubOf(at.state)
  await sleep(7500)
  assert.equal(await old.claim(), false)
  assert.deepEqual([old.released, old.asked, old.isHolder()], [1, 20, false])
  assert.equal((await hubOf(at.state)).pid, pid)
  assert.deepEqual((await two.list()).map(p => p.isOnline), [true, true])
  old.close()
  quiet.child.kill()
  two.child.kill()
})

test('a hub and a member that do not understand each other say so, and nothing hangs', async () => {
  const s = await serve()
  const said = await sayTo(await controlOf(s.state), `${JSON.stringify({ join: { protocol: 99, version: '9.0.0', folder: '/a', run: 'r'.repeat(16) } })}\n`)
  assert.deepEqual(JSON.parse(said), { refused: { protocol: 1, version, isService: false } })
  s.child.kill()

  await Promise.all([[false, /version 9\.0\.0 .*Restart that session/], [true, /service is of version 9\.0\.0.*\/concepts map service/]].map(async ([isService, words]) => {
    const at = await shared()
    const hub = await oddHub(at.state, { refused: { protocol: 99, version: '9.0.0', isService } })
    const from = Date.now()
    const one = await serve(at)
    assert.equal(one.address, null)
    assert.match(one.said[0].note, words)
    assert.ok(Date.now() - from < 2000)
    // Said once, and tried again now and then: there may be another hub by then.
    await sleep(2500)
    assert.equal(one.said.length, 1)
    assert.ok(hub.heard.filter(Boolean).length <= 3, JSON.stringify(hub.heard))
    hub.close()
    await one.heard(said => said.address)
    one.child.kill()
    await ends(one.child.pid)
  }))
})
