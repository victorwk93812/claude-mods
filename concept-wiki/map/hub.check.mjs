// Checks who serves the page, and what becomes of the others when it ends: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { browser, filesOf, holderOf, kill9, project, second, serve, shared, socketIn, until } from './check/world.mjs'

const third = await project('third-project')
/** The page over SSH's socket, which is where it was whichever session serves it. */
const pageOf = (s, more = s) => browser({ at: socketIn(s.state), key: s.address.key, place: more.place, run: more.run })

test('a hub is killed while two members are joined: one takes over, the other joins it, and both answer', async () => {
  const at = await shared()
  const all = [await serve(at), await serve({ ...at, dir: second }), await serve({ ...at, dir: third })]
  const [one, two, three] = all
  assert.equal(await holderOf(all), one)
  two.tell({ id: 'mutex', state: 'answering', text: 'half an ans' })
  assert.equal((await two.chat()).partial, 'half an ans')
  const from = Date.now()
  await kill9(one.child)
  for (const s of [two, three]) {
    const page = pageOf(s)
    // Back at the same address, with the same runs: what the page shows still holds.
    await until(async () => (await page.data().catch(() => ({}))).run === s.run, 'the member')
    assert.ok(Date.now() - from < 3000, `${Date.now() - from} ms`)
  }
  // The answer that was under way shows on.
  const { state, partial } = await pageOf(two).chat()
  assert.deepEqual([state, partial], ['answering', 'half an ans'])
  two.tell({ id: 'mutex', state: 'saved' })
  for (const s of [two, three]) {
    assert.equal((await s.heard(said => said.address)).address.local, one.address.local)
    assert.equal((await pageOf(s).post('/ask', { id: 'mutex', question: `for ${s.place}` })).status, 202)
    assert.deepEqual((await s.heard(said => said.ask)).ask, { id: 'mutex', question: `for ${s.place}` })
  }
  const list = await pageOf(two).list()
  assert.deepEqual(list.map(p => [p.name, p.isOnline]), [['second-project', true], ['third-project', true], ['first-project', false]])
  // The one that is gone can still be read.
  assert.deepEqual((await pageOf(two, { place: one.place }).data()).nodes.length, 4)
  assert.equal((await filesOf(at.state)).length, 4)
  two.child.kill()
  three.child.kill()
})

test('of sessions that find a dead socket at once, one gets the address and the others join', async () => {
  const at = await shared()
  const settled = async all => {
    const { key } = (await all[0].heard(said => said.address)).address
    const page = browser({ at: socketIn(at.state), key, place: '' })
    for (const s of all.slice(1)) await s.heard(said => said.address)
    // An address is said for other reasons too, so it alone doesn't tell of a new hub.
    const holder = await until(() => holderOf(all), 'a hub')
    // Long enough for a second one to turn up, or a socket to be lost.
    await sleep(500)
    assert.equal(await holderOf(all), holder)
    for (const s of all) assert.deepEqual(s.said.filter(one => one.address?.note || one.address?.sshNote), [])
    assert.deepEqual((await page.list()).map(p => p.isOnline), [true])
    assert.equal((await filesOf(at.state)).length, 4)
    return holder
  }
  let holder = await serve(at)
  for (const isWaiting of [false, true]) {
    await kill9(holder.child)
    const all = await Promise.all([1, 2, 3, 4].map(() => serve({ ...at, isWaiting, isRacing: true })))
    holder = await settled(all)
    // Those left find this one dead at about the same time too.
    await kill9(holder.child)
    const left = all.filter(s => s !== holder)
    holder = await settled(left)
    for (const s of left) if (s !== holder) s.child.kill()
  }
  holder.child.kill()
})

test('a hub that is stopped is not dead: /concepts map gives a port of its own till it is', async () => {
  const one = await serve()
  const at = { port: one.port, state: one.state, fake: one.fake }
  const member = await serve({ ...at, dir: third })
  one.child.kill('SIGSTOP')
  const waiting = await serve({ ...at, dir: second, isWaiting: true })
  assert.match(waiting.said[0].note, /doesn't answer/)
  const two = await serve({ ...at, dir: second })
  assert.match(two.address.note, /doesn't answer/)
  assert.match(two.address.sshNote, /doesn't answer/)
  assert.match(two.address.ssh, new RegExp(`^ssh -L 4748:127.0.0.1:${two.at} `))
  assert.deepEqual((await two.list()).map(one => one.name), ['second-project'])
  // One that had joined finds out when it is asked for the map.
  member.tell({ claim: true })
  assert.match((await member.heard(said => said.address?.note)).address.note, /doesn't answer/)
  await kill9(one.child)
  for (const s of [two, member, waiting]) {
    const { address } = await s.heard(said => said.address && !said.address.note)
    assert.deepEqual([address.local, address.sshNote], [one.address.local, ''])
    s.child.kill()
  }
})
