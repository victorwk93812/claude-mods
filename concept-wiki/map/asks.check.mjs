// Checks how questions and new concepts get to a session and back: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { callUp } from './channel.mjs'
import { NOTE, browser, controlOf, folder, holderOf, kill9, project, second, serve, shared, top, until } from './check/world.mjs'
import { placeOf } from './projects.mjs'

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

test('an answer is heard as it is written, over a line that ends with it', async () => {
  const s = await serve()
  // Nothing under way: said, and over.
  const idle = s.listen()
  await until(() => idle.isOver)
  assert.deepEqual([idle.status, idle.heard], [200, []])

  await s.post('/ask', { id: 'mutex', question: 'why?' })
  const line = s.listen()
  await until(() => line.heard.length)
  assert.deepEqual(line.heard, [{ state: 'asked', at: 0, add: '' }])
  assert.match(line.headers['content-type'], /^text\/event-stream/)
  assert.match(line.headers['cache-control'], /no-store.*no-transform/)
  const tell = async text => {
    const { length } = line.heard
    const from = performance.now()
    s.tell({ id: 'mutex', state: 'answering', text })
    await until(() => line.heard.length > length)
    return performance.now() - from
  }
  const times = []
  for (const text of ['It is', 'It is a lo', 'It is a lock, 鎖 😀']) times.push(await tell(text))
  assert.ok(Math.min(...times) < 200, `${times}`)
  assert.deepEqual(line.heard.slice(1), [{ state: 'answering', at: 0, add: 'It is' }, { state: 'answering', at: 5, add: ' a lo' }, { state: 'answering', at: 10, add: 'ck, 鎖 😀' }])
  // One that comes later gets all there is, and one that starts anew is sent as a whole.
  const second = s.listen()
  await until(() => second.heard.length)
  assert.equal(second.text(), 'It is a lock, 鎖 😀')
  second.close()
  await tell('Better: a gate')
  assert.deepEqual(line.heard.at(-1), { state: 'answering', at: 0, add: 'Better: a gate' })
  // Another concept's answer isn't heard here.
  const { length } = line.heard
  await s.post('/ask', { id: 'other', question: 'and this?' })
  s.tell({ id: 'other', state: 'answering', text: 'other' })
  await sleep(150)
  assert.equal(line.heard.length, length)
  s.tell({ id: 'mutex', state: 'saved' })
  await until(() => line.isOver)
  assert.deepEqual(line.heard.at(-1), { state: 'saved', at: 0, add: '' })
  s.child.kill()
})

test('an open line is no way around the key: with a new one it ends', async () => {
  const s = await serve()
  await s.post('/ask', { id: 'mutex', question: 'why?' })
  s.tell({ id: 'mutex', state: 'answering', text: 'It is' })
  const refused = s.listen('mutex', { 'x-concepts-token': 'k'.repeat(43) })
  await until(() => refused.isOver)
  assert.deepEqual([refused.status, refused.heard], [401, []])
  const line = s.listen()
  await until(() => line.text() === 'It is')
  // A new key counts for what is open too.
  await writeFile(join(s.state, 'concept-wiki', 'key'), 'n'.repeat(43))
  s.tell({ id: 'mutex', state: 'answering', text: 'It is secret' })
  await until(() => line.isOver)
  assert.equal(line.text(), 'It is')
  s.child.kill()
})

test('an answer is stopped, and a concept marked, by a session that can', async () => {
  const s = await serve()
  assert.deepEqual((await s.data()).can, ['stop', 'unclear', 'remove'])
  assert.deepEqual((await s.chat()).can, ['stop', 'unclear', 'remove'])
  // Nothing to stop.
  assert.equal((await s.post('/stop?id=mutex', {})).status, 204)
  await s.post('/ask', { id: 'mutex', question: 'why?' })
  assert.equal((await s.post('/stop?id=mutex', {})).status, 202)
  assert.deepEqual(await s.heard(one => one.stop), { stop: 'mutex' })
  assert.equal((await s.post('/unclear?id=mutex', { isUnclear: true })).status, 202)
  assert.deepEqual(await s.heard(one => one.unclear), { unclear: { id: 'mutex', isUnclear: true } })
  assert.deepEqual(s.orders().map(one => Object.keys(one)[0]), ['ask', 'stop', 'unclear'])

  // One of 0.4.0 says nothing of what it can do, and is asked for nothing it doesn't know.
  const folder = join(top, 'older-project')
  await project('older-project')
  const { channel } = await callUp(await controlOf(s.state), { join: { protocol: 1, version: '0.4.0', folder, run: 'r'.repeat(16), since: 1, front: 0 } })
  const lines = []
  channel.onLine(one => lines.push(one))
  const older = browser({ at: s.at, key: s.address.key, place: placeOf(folder), run: 'r'.repeat(16) })
  await until(async () => (await older.call('/data')).status === 200)
  assert.deepEqual([(await older.data()).can, (await older.chat()).can], [[], []])
  assert.equal((await older.post('/ask', { id: 'mutex', question: 'why?' })).status, 202)
  const refused = [await older.post('/stop?id=mutex', {}), await older.post('/unclear?id=mutex', { isUnclear: true }), await older.post('/remove?id=mutex', {}), await older.post('/restore?id=mutex', { stamp: 5 })]
  assert.deepEqual(refused.map(one => one.status), [501, 501, 501, 501])
  assert.match(refused[0].text, /older version/)
  await until(() => lines.some(one => one.ask))
  await sleep(100)
  assert.ok(!lines.some(one => ['stop', 'unclear', 'remove', 'restore'].some(name => name in one)), JSON.stringify(lines))
  channel.close()
  s.child.kill()
})

test('a concept is deleted and put back by the session, which says how it went', async () => {
  const s = await serve()
  await s.post('/ask', { id: 'mutex', question: 'why?' })
  const line = s.listen()
  const removing = s.post('/remove?id=mutex', {})
  const { remove } = await s.heard(one => one.remove)
  assert.deepEqual(remove, { job: remove.job, id: 'mutex' })
  s.tell({ id: 'mutex', state: 'failed', reason: 'stopped' })
  s.tell({ made: { job: remove.job, id: 'mutex', stamp: 1234 } })
  assert.deepEqual([(await removing).status, (await removing).text], [200, '{"stamp":1234}'])
  await until(() => line.isOver)
  // How its last question went is forgotten: the next concept of its name has none.
  assert.equal((await s.chat()).state, '')

  const again = s.post('/remove?id=mutex', {})
  s.tell({ made: { job: (await s.heard(one => one.remove)).remove.job, reason: 'It was deleted already.' } })
  assert.deepEqual([(await again).status, (await again).text], [503, 'It was deleted already.'])

  // What is put back is in no graph.
  const restoring = s.post('/restore?id=gone', { stamp: 1234 })
  const { restore } = await s.heard(one => one.restore)
  assert.deepEqual(restore, { job: restore.job, id: 'gone', stamp: 1234 })
  s.tell({ made: { job: restore.job, id: 'gone' } })
  assert.equal((await restoring).status, 204)
  // Deleting takes no answer's place, and is told of when the session goes.
  for (const id of ['mutex', 'other']) assert.equal((await s.post('/ask', { id, question: 'a' })).status, 202)
  const last = s.post('/remove?id=fourth', {})
  await s.heard(one => one.remove)
  assert.equal((await s.post('/ask', { id: 'third', question: 'b' })).status, 202)
  s.tell({ made: { job: 'another', id: 'fourth', stamp: 1 } })
  s.child.kill()
  await last.catch(() => undefined)
})

test('of two sessions, the one that answers is stopped when the other deletes', async () => {
  const at = { ...(await shared()), isWaiting: true }
  const one = await serve(at)
  assert.equal((await one.post('/ask', { id: 'mutex', question: 'why?' })).status, 202)
  await one.heard(said => said.ask)
  one.tell({ id: 'mutex', state: 'answering', text: 'So' })
  const two = await serve(at)
  assert.equal((await two.post('/remove?id=mutex', {}, { 'x-concepts-run': 'r'.repeat(16) })).status, 412)
  const removing = two.post('/remove?id=mutex', {})
  assert.deepEqual(await one.heard(said => said.stop), { stop: 'mutex' })
  const { remove } = await two.heard(said => said.remove)
  // A job is its own session's to finish.
  one.tell({ made: { job: remove.job, id: 'mutex', stamp: 1 } })
  await sleep(100)
  two.tell({ made: { job: remove.job, id: 'mutex', stamp: 2 } })
  assert.equal((await removing).text, '{"stamp":2}')
  assert.deepEqual(one.orders().map(said => Object.keys(said)[0]), ['ask', 'stop'])
  one.child.kill()
  two.child.kill()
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
  assert.deepEqual([(await making).status, (await making).text], [503, 'The session closed before it was done.'])

  // What is there can be read, and nothing asked.
  const data = await member.data()
  assert.deepEqual([data.run, data.nodes.map(node => node.id)], ['', ['mutex']])
  for (const [path, value] of [['/ask', { id: 'mutex', question: 'hm?' }], ['/new', { title: 'x' }], ['/open?id=mutex', {}], ['/remove?id=mutex', {}], ['/restore?id=gone', { stamp: 5 }]]) {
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
