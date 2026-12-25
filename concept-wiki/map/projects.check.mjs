// Checks the list of projects: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { folder, kill9, listIn, placeIn, project, readList, second, serve, shared, top, until } from './check/world.mjs'
import { tellApart } from './projects.mjs'

test('a project is listed with what is in it, and kept when its session ends', async () => {
  const long = Date.now() + 1e9
  const busy = await project('busy', {
    a: { id: 'a', summary: 's', review: { due: 1 } },
    b: { id: 'b', summary: 's', review: { due: long }, isUnclear: true },
    c: { id: 'c', open: ['x'], review: { due: 1 } },
  })
  const at = await shared()
  const one = await serve(at)
  const two = await serve({ ...at, dir: busy })
  const from = Date.now()
  await kill9(two.child)
  const listed = await until(async () => (await one.list()).find(p => p.name === 'busy' && !p.isOnline), 'offline')
  // A concept with no summary has nothing to review yet.
  assert.deepEqual({ ...listed, seen: 0 }, {
    place: placeIn(busy), name: 'busy', where: '', isOnline: false, isHidden: false, canHide: true, seen: 0, counts: { concepts: 3, due: 1, unclear: 2 },
  })
  assert.ok(listed.seen >= from && listed.seen <= Date.now())
  // Read anew when it changes.
  await writeFile(join(busy, 'graph.json'), JSON.stringify({ version: 1, nodes: { a: { id: 'a' } } }))
  assert.equal((await one.list())[1].counts.concepts, 1)
  await writeFile(join(busy, 'graph.json'), '{"version":1,"nod')
  assert.equal((await one.list())[1].counts, null)
  assert.equal((await stat(listIn(at.state))).mode & 0o777, 0o600)
  one.child.kill()

  // And there for a session that starts later.
  const three = await serve({ ...at, dir: second })
  assert.deepEqual((await three.list()).map(p => p.name), ['second-project', 'busy', 'first-project'].sort((a, b) => (a === 'second-project' ? -1 : b === 'second-project' ? 1 : 0)))
  three.child.kill()
})

test('the first concept of an empty project can be made from the page, and keeps it listed', async () => {
  const at = await shared()
  const hub = await serve(at)
  const empty = join(top, 'empty', '.concepts')
  await mkdir(join(top, 'empty'))
  const s = await serve({ ...at, dir: empty })
  const entry = async () => (await hub.list()).find(p => p.name === 'empty')
  assert.deepEqual(await entry(), {
    place: s.place, name: 'empty', where: '', isOnline: true, isHidden: false, canHide: false, seen: 0, counts: { concepts: 0, due: 0, unclear: 0 },
  })
  assert.deepEqual([(await s.data()).nodes, (await s.data()).run], [[], s.run])
  assert.equal((await s.post('/hide', { isHidden: true })).status, 409)
  assert.equal((await s.post('/ask', { id: 'mutex', question: 'why?' })).status, 404)
  assert.equal((await s.post('/new', { title: 'A' }, { 'x-concepts-run': hub.run })).status, 412)

  const making = s.post('/new', { title: 'Mutex' })
  const { make } = await s.heard(said => said.make)
  assert.equal(make.title, 'Mutex')
  assert.deepEqual((await readList(at.state)).map(p => p.name), ['first-project'])
  // As the session does it.
  await project('empty')
  s.tell({ made: { job: make.job, id: 'mutex', isAsking: true } })
  assert.deepEqual([(await making).status, (await making).text], [200, '{"id":"mutex"}'])
  assert.deepEqual((await s.data()).nodes.map(node => node.id), ['mutex'])
  assert.equal((await s.chat()).state, 'asked')
  await until(async () => (await readList(at.state)).length === 2, 'the project in the file')
  assert.deepEqual([(await entry()).canHide, (await entry()).counts.concepts], [true, 1])
  await kill9(s.child)
  await until(async () => (await entry())?.isOnline === false, 'it to be offline')
  assert.equal((await s.data()).nodes.length, 1)
  hub.child.kill()
})

test('an empty project leaves the list with its session, and is never in the file', async () => {
  const at = await shared()
  const hub = await serve(at)
  await mkdir(join(top, 'blank'))
  const blank = { ...at, dir: join(top, 'blank', '.concepts') }
  const one = await serve(blank)
  const two = await serve(blank)
  assert.equal((await hub.list()).length, 2)
  // Long enough for the hub to have looked after its list.
  await sleep(2500)
  await kill9(one.child)
  assert.equal((await two.call('/data')).status, 200)
  await kill9(two.child)
  await until(async () => (await hub.list()).length === 1, 'the list without it')
  for (const [method, path] of [['GET', '/data'], ['POST', '/new'], ['POST', '/hide']]) assert.equal((await two.call(path, { method })).status, 404)
  assert.deepEqual((await readList(at.state)).map(p => p.name), ['first-project'])
  hub.child.kill()
})

test('a project is hidden and shown, online or not, and nothing of it is deleted', async () => {
  const at = await shared()
  const s = await serve(at)
  const before = await readFile(join(folder, 'graph.json'), 'utf8')
  const isHidden = async () => (await s.list())[0].isHidden
  assert.equal((await s.post('/hide', { isHidden: true })).status, 204)
  assert.equal(await isHidden(), true)
  // By its address it still opens, and answers.
  assert.equal((await s.data()).run, s.run)
  assert.equal((await s.post('/ask', { id: 'mutex', question: 'why?' })).status, 202)
  // Seen again, it stays hidden.
  await kill9(s.child)
  const two = await serve(at)
  assert.equal((await two.list())[0].isHidden, true)
  assert.equal((await two.post('/hide', { isHidden: false })).status, 204)
  assert.equal((await two.list())[0].isHidden, false)
  assert.equal(await readFile(join(folder, 'graph.json'), 'utf8'), before)
  for (const isHidden of [undefined, 'true', 1, null]) assert.equal((await two.post('/hide', { isHidden })).status, 400)
  two.child.kill()
})

test('a folder that is gone is not shown, and is back when it is', async () => {
  const moved = await project('moved')
  const at = await shared()
  const two = await serve({ ...at, dir: moved })
  const s = await serve(at)
  await kill9(two.child)
  await until(async () => (await s.list().catch(() => [])).length === 2, 'both')
  await rename(join(top, 'moved'), join(top, 'away'))
  assert.deepEqual((await s.list()).map(p => p.name), ['first-project'])
  assert.equal((await s.call('/data', { to: placeIn(moved) })).status, 404)
  assert.equal((await readList(at.state)).length, 2)
  await rename(join(top, 'away'), join(top, 'moved'))
  assert.equal((await s.list()).length, 2)
  assert.equal((await s.call('/data', { to: placeIn(moved) })).status, 200)
  s.child.kill()
})

test('a spoiled file is set aside, and what is odd in a good one is passed over', async () => {
  await Promise.all(['{"version":1,"proj', '', '[]', 'null', '{"projects":{}}'].map(async spoiled => {
    const at = await shared()
    await mkdir(join(at.state, 'concept-wiki'), { recursive: true })
    await writeFile(listIn(at.state), spoiled)
    const s = await serve(at)
    assert.deepEqual((await s.list()).map(p => p.name), ['first-project'])
    const [aside] = (await readdir(join(at.state, 'concept-wiki'))).filter(name => name.includes('.broken-'))
    assert.equal(await readFile(join(at.state, 'concept-wiki', aside), 'utf8'), spoiled)
    // Spoiled while it is in use, too.
    await writeFile(listIn(at.state), spoiled)
    await until(async () => (await s.list()).length === 1, 'the project again')
    s.child.kill()
  }))
  const at = await shared()
  await mkdir(join(at.state, 'concept-wiki'), { recursive: true })
  const odd = [null, 7, {}, { folder: 'here' }, { folder: join(top, 'x', '..', 'first-project') }, { folder: ['/a'] }, { folder: join(top, 'second-project'), name: 7, seen: 'x', isHidden: 'x' }]
  await writeFile(listIn(at.state), JSON.stringify({ version: 1, projects: odd }))
  const s = await serve(at)
  assert.deepEqual((await s.list()).map(p => [p.name, p.seen > 0, p.isHidden]), [['first-project', true, false], ['second-project', false, false]])
  s.child.kill()
})

test('hostile names and paths are listed as they are, and lead only to their own project', async () => {
  const at = await shared()
  const names = ['<img src=x onerror=alert(1)>', '"; rm -rf ~', 'a%2e%2e', '__proto__', '\u202egnp.exe', 'line\nbreak']
  const all = []
  for (const name of names) all.push(await serve({ ...at, dir: await project(join('odd', name)) }))
  assert.deepEqual((await all[0].list()).map(p => p.name).sort(), [...names].sort())
  for (const s of all) {
    const data = await s.data()
    assert.deepEqual([data.project, data.place, data.run], [s.child.spawnargs.at(-2).split('/').at(-2), s.place, s.run])
  }
  // The hub goes last, so that nobody has to take over.
  for (const s of all.reverse()) s.child.kill()
})

test('projects of one name show enough of their path to tell them apart', () => {
  assert.deepEqual(tellApart(['/home/you/a/app', '/home/you/b/app', '/home/you/c']), ['a/app', 'b/app', ''])
  assert.deepEqual(tellApart(['/x/a/src/app', '/y/a/src/app']), ['x/a/src/app', 'y/a/src/app'])
  assert.deepEqual(tellApart(['/app', '/x/app']), ['/app', 'x/app'])
  assert.deepEqual(tellApart(['/a/one', '/b/two']), ['', ''])
})
