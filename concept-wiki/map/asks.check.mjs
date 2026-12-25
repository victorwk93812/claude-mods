// Checks how questions and new concepts get to a session and back: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { NOTE, folder, holderOf, kill9, second, serve, shared, until } from './check/world.mjs'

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
  s.tell({ id: '../x', state: 'answering' })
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

test('two projects are online at once, and each answers its own', async () => {
  const at = await shared()
  const one = await serve(at)
  const two = await serve({ ...at, dir: second })
  assert.deepEqual((await one.list()).map(p => [p.name, p.isOnline]), [['first-project', true], ['second-project', true]])
  assert.equal(two.address.local, one.address.local)
  assert.notEqual(one.run, two.run)
  // Both have a concept of this name.
  for (const [s, question] of [[one, 'for the first'], [two, 'for the second']]) {
    assert.equal((await s.post('/ask', { id: 'mutex', question })).status, 202)
    assert.deepEqual((await s.heard(said => said.ask)).ask, { id: 'mutex', question })
    s.tell({ id: 'mutex', state: 'answering', text: question })
  }
  assert.deepEqual([(await one.chat()).partial, (await two.chat()).partial], ['for the first', 'for the second'])
  assert.deepEqual([one.orders().length, two.orders().length], [1, 1])
  const making = two.post('/new', { title: 'New' })
  const { make } = await two.heard(said => said.make)
  // A job is its own session's to finish.
  one.tell({ made: { job: make.job, id: 'other' } })
  await sleep(100)
  two.tell({ made: { job: make.job, id: 'mutex' } })
  assert.equal((await making).text, '{"id":"mutex"}')
  two.child.kill()
  one.child.kill()
})

test('a session that goes away while it answers is told of at once, and the project is then offline', async () => {
  const at = await shared()
  const all = [await serve(at), await serve({ ...at, dir: second })]
  const hub = await holderOf(all)
  const member = all.find(s => s !== hub)
  assert.equal((await member.post('/ask', { id: 'mutex', question: 'why?' })).status, 202)
  member.tell({ id: 'mutex', state: 'answering', text: 'It is' })
  assert.equal((await member.chat()).state, 'answering')
  const making = member.post('/new', { title: 'Never' })
  await member.heard(said => said.make)
  await kill9(member.child)
  const { state, reason, run } = await until(async () => {
    const chat = await member.chat()
    return chat.state === 'failed' && chat
  }, 'the failure', 1000)
  assert.deepEqual([state, reason, run], ['failed', 'The session closed before the answer was done.', ''])
  assert.deepEqual([(await making).status, (await making).text], [503, 'The session closed before it was made.'])

  // What is there can be read, and nothing asked.
  const data = await member.data()
  assert.deepEqual([data.run, data.nodes.map(node => node.id)], ['', ['mutex']])
  for (const [path, value] of [['/ask', { id: 'mutex', question: 'hm?' }], ['/new', { title: 'x' }], ['/open?id=mutex', {}]]) {
    const { status, text } = await member.post(path, value)
    assert.deepEqual([status, text], [409, 'This project is offline. Open Claude Code in it to ask.'])
  }
  assert.deepEqual((await hub.list()).map(p => [p.place === hub.place, p.isOnline]), [[true, true], [false, false]])
  assert.deepEqual(hub.orders(), [])
  hub.child.kill()
})

test('of two sessions in one project the last to ask for the map gets the questions, else the newest', async () => {
  const at = await shared()
  const wait = { ...at, isWaiting: true }
  const one = await serve(wait)
  const two = await serve(wait)
  assert.equal((await one.list()).length, 1)
  assert.deepEqual([(await one.data()).run, two.run === one.run], [two.run, false])
  // Typed while the first answered, it reaches neither.
  assert.equal((await one.post('/ask', { id: 'mutex', question: 'hm?' }, { 'x-concepts-run': one.run })).status, 412)
  assert.equal((await two.post('/ask', { id: 'mutex', question: 'why?' })).status, 202)
  await two.heard(said => said.ask)
  two.tell({ id: 'mutex', state: 'answering', text: 'So' })
  await two.chat()

  one.tell({ claim: true })
  await one.heard(said => said.address)
  assert.equal((await one.data()).run, one.run)
  // The other's answer goes on, and is shown.
  assert.equal((await one.chat()).partial, 'So')
  one.tell({ id: 'mutex', state: 'failed', reason: 'not its to say' })
  assert.equal((await one.chat()).state, 'answering')
  two.tell({ id: 'mutex', state: 'saved' })
  assert.equal((await one.chat()).state, 'saved')

  // The one put first stays so, whoever comes, and whichever is the hub.
  const three = await serve(wait)
  assert.equal(three.run, one.run)
  const hub = await holderOf([one, two, three])
  assert.equal(hub, one)
  await kill9(one.child)
  const run = await until(async () => {
    const now = await three.data().catch(() => ({}))
    return now.run && now.run !== one.run && now.run
  }, 'the next session')
  assert.equal((await three.post('/ask', { id: 'mutex', question: 'now?' }, { 'x-concepts-run': run })).status, 202)
  await three.heard(said => said.ask)
  assert.equal(two.orders().length, 1)
  two.child.kill()
  three.child.kill()
})
