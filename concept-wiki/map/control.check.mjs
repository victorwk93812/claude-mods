// Checks the control socket, and what is left when a process ends: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { link, mkdir, readdir, rm, stat, utimes } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { call, children, controlOf, ends, filesOf, hubOf, isAlive, kill9, readList, sayTo, second, serve, shared, top, until } from './check/world.mjs'
import { controlSocket, placesIn, safeName } from './control.mjs'

test('the sockets are for this user alone, and a session set to another port joins there too', async () => {
  const one = await serve()
  const { port, state } = one
  const holder = `holder-${safeName(hostname())}`
  const [name] = await readdir(join(state, 'concept-wiki', holder))
  assert.deepEqual(await filesOf(state), [holder, join(holder, name), 'key', one.socket.split('/').at(-1)].sort())
  for (const [path, mode] of [['', 0o700], [holder, 0o700], [join(holder, name), 0o600], [one.socket.split('/').at(-1), 0o600]]) {
    assert.equal((await stat(join(state, 'concept-wiki', path))).mode & 0o777, mode, path)
  }
  const two = await serve({ state, dir: second })
  assert.notEqual(two.port, port)
  assert.equal(two.at, port)
  assert.equal((await two.list()).length, 2)
  await assert.rejects(call(two.port, '/'))
  two.child.kill()
  one.child.kill()
})

test('nothing said on the port or the browser socket makes a hub let go, nor does nonsense on the control socket', async () => {
  const s = await serve()
  const { socket } = s
  const release = '{"release":true}\n'
  for (const at of [s.at, socket]) {
    assert.match(await sayTo(at, release), /^HTTP\/1.1 400 /)
    const headers = { host: '127.0.0.1:4747', 'x-concepts-token': s.address.key, 'x-concepts-run': s.run }
    for (const path of ['/', '/release', '/holder']) {
      const { status, text } = await call(at, path, { method: 'POST', headers, body: release })
      assert.equal(status, 404)
      assert.ok(!text.includes('released'))
    }
  }
  // And HTTP gets nothing from the control socket, whatever follows its first line.
  const control = await controlOf(s.state)
  assert.equal(await sayTo(control, `POST / HTTP/1.1\r\n\r\n${release}`), '')
  assert.equal(await sayTo(control, `${'x'.repeat(5000)}\n${release}`), '')
  const long = 'x'.repeat(300_000)
  for (const line of [
    '', 'null', '7', '[]', '{}', '{"release":1}', '{"release":true}', '{"join":null}', long, `{"join":{"folder":"${long}"}}`,
  ]) assert.equal(await sayTo(control, `${line}\n{"release":true,"service":true}\n`), '', line.slice(0, 40))
  // One that would join has to say sensibly who it is.
  const join_ = more => JSON.stringify({ join: { protocol: 1, version: '0', folder: '/nowhere', run: 'r'.repeat(16), since: 1, front: 0, ...more } })
  for (const more of [{ folder: 'here' }, { folder: '/a/../b' }, { folder: '/a\0' }, { folder: ['/a'] }, { folder: undefined }, { run: 'short' }, { run: 7 }]) {
    assert.equal(await sayTo(control, `${join_(more)}\n`), '', JSON.stringify(more))
  }
  // Once in, lines that make no sense are passed over.
  const noise = ['', 'null', '[]', '{"made":7}', '{"made":{}}', '{"made":{"job":"constructor"}}', '{"id":{}}', '{"id":"../x","state":"answering"}', '{"id":"mutex","state":"toString"}', '{"join":{}}', '{"release":true,"service":true}', long]
  assert.match(await sayTo(control, `${join_({})}\n${noise.join('\n')}\n{"front":"soon"}\n`), /^\{"joined":.*\n(\{"address":.*\n)?\{"heard":true\}\n/)
  assert.deepEqual((await readList(s.state)).map(one => one.name), ['first-project'])
  assert.equal((await s.call('/data')).status, 200)
  assert.deepEqual(s.orders(), [])
  assert.equal((await hubOf(s.state)).pid, s.child.pid)
  s.child.kill()
})

/** Folder and places of a control socket, with a dead socket's file to copy. */
async function graveyard(name) {
  const folder = join(top, name)
  await mkdir(folder)
  const places = placesIn(folder, 'here')
  const dead = join(folder, 'dead')
  await kill9(await new Promise(resolve => {
    const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(${JSON.stringify(dead)}, () => console.log(1))`])
    child.stdout.once('data', () => resolve(child))
  }))
  await mkdir(places.holder)
  return { places, dead }
}

test('many takers of a dead control socket never both have it', async () => {
  const { places, dead } = await graveyard('many')
  for (let round = 0; round < 60; round++) {
    await mkdir(places.holder, { recursive: true })
    for (const name of ['a', 'b']) await link(dead, join(places.holder, name))
    const takers = Array.from({ length: 6 }, () => controlSocket(places))
    // Out of step by a little, so that they meet at every point.
    const took = await Promise.all(takers.map(async (one, i) => {
      for (let n = 0; n < (i * round) % 11; n++) await new Promise(setImmediate)
      return one.take(() => undefined)
    }))
    assert.equal(took.filter(Boolean).length, 1)
    const holder = takers[took.indexOf(true)]
    assert.equal(await holder.isInPlace(), true)
    // Another's end, in whatever state, leaves the holder be.
    for (const one of takers) if (one !== holder) one.close()
    assert.equal(await takers[0].take(() => undefined) && takers[0] !== holder, false)
    assert.equal(await holder.isInPlace(), true)
    holder.close()
  }
  assert.deepEqual(await readdir(places.folder), ['dead'])
})

test('what a killed session left on its way is cleared, but not what is under way', async () => {
  const { places, dead } = await graveyard('drafts')
  for (const name of ['old', 'new']) {
    await mkdir(join(places.folder, places.draft + name))
    await link(dead, join(places.folder, places.draft + name, name))
  }
  const longAgo = new Date(Date.now() - 120_000)
  await utimes(join(places.folder, `${places.draft}old`), longAgo, longAgo)
  const one = controlSocket(places)
  assert.equal(await one.take(() => undefined), true)
  one.close()
  assert.deepEqual((await readdir(places.folder)).sort(), [`${places.draft}new`, 'dead'].sort())
})

test('processes that are killed with the control socket never both have it', async () => {
  const { places } = await graveyard('killed')
  const inside = join(places.folder, 'inside')
  // `inside` can be made only while no other process is between the two lines.
  const script = `
    import { rmSync, writeFileSync } from 'node:fs'
    import { setTimeout as sleep } from 'node:timers/promises'
    import { controlSocket } from ${JSON.stringify(new URL('./control.mjs', import.meta.url).href)}
    const one = controlSocket(${JSON.stringify(places)})
    setTimeout(() => { throw new Error('never had it') }, 10_000)
    for (let left = 3; ;) {
      if (!(await one.take(() => undefined))) { await sleep(Math.random() * 4); continue }
      writeFileSync(inside, '', { flag: 'wx' })
      await sleep(Math.random() * 4)
      if (!(await one.isInPlace())) throw new Error('lost its socket')
      rmSync(inside)
      if (!--left) process.kill(process.pid, 'SIGKILL')
      one.close()
      await sleep(Math.random() * 4)
    }`.replaceAll('inside,', `${JSON.stringify(inside)},`).replace('rmSync(inside)', `rmSync(${JSON.stringify(inside)})`)
  const lane = async () => {
    for (let i = 0; i < 12; i++) {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script])
      children.add(child)
      let errors = ''
      child.stderr.on('data', piece => { errors += piece })
      const signal = await new Promise(resolve => child.on('close', (_, signal) => resolve(signal)))
      assert.deepEqual([signal, errors], ['SIGKILL', ''])
    }
  }
  await Promise.all([lane(), lane(), lane(), lane()])
})

test('machines that share a folder keep to their own sockets', async () => {
  const state = join(top, 'home')
  const one = await serve({ state, machine: 'one' })
  const two = await serve({ state, machine: 'two' })
  assert.notEqual(one.socket, two.socket)
  assert.equal((await one.call('/data')).status, 200)
  // Dead as far as this machine can tell, and still not its to touch.
  await kill9(two.child)
  const before = await filesOf(state)
  const next = await serve({ state, machine: 'one', dir: second })
  assert.equal(next.at, one.at)
  next.child.kill()
  await ends(next.child.pid)
  one.child.kill()
  await ends(one.child.pid)
  assert.deepEqual(await filesOf(state), before.filter(name => !name.includes('-one')))
  assert.equal((await filesOf(state)).length, 4)

  const names = ['a.b', 'a-b', 'a/b', 'a b', '../x', 'a'.repeat(40), 'a'.repeat(41), 'é', '']
  assert.equal(new Set(names.map(safeName)).size, names.length)
  for (const name of names) assert.match(safeName(name), /^[\w.-]{1,24}$/)
})

test('a path at the limit works, and one past it is not tried', async () => {
  const folder = join(top, 'limit')
  await mkdir(folder)
  const long = size => join(folder, 'y'.repeat(size))
  let size = 1
  while (!placesIn(long(size + 1), 'here').why) size++
  const places = placesIn(long(size), 'here')
  await mkdir(places.folder)
  const one = controlSocket(places)
  assert.equal(await one.take(() => undefined), true)
  assert.equal(await one.isInPlace(), true)
  one.close()
  assert.match(placesIn(long(size + 1), 'here').why, / 1 bytes too long/)
  // Counted in bytes, as the system does.
  assert.notEqual(placesIn(join(folder, 'é'.repeat(size - 1)), 'here').why, '')
})

test('the sockets come back when their folder is emptied, and so do the members', async () => {
  const at = await shared()
  const s = await serve(at)
  const two = await serve({ ...at, dir: second })
  await rm(join(s.state, 'concept-wiki'), { recursive: true })
  const { address } = await s.heard(said => said.address?.key !== s.address.key)
  const signed = { host: 'localhost', 'x-concepts-token': address.key }
  const names = () => call(s.socket, '/projects', { headers: signed }).then(({ text }) => JSON.parse(text).projects.map(one => one.name), () => [])
  assert.deepEqual(await until(async () => (await names()).length === 2 && names(), 'both projects'), ['first-project', 'second-project'])
  assert.equal((await call(s.port, '/')).status, 200)
  two.child.kill()
  s.child.kill()
})

test('the server ends with its session, however that ends, and leaves no socket', async () => {
  for (const end of [child => child.stdin.end(), child => child.kill('SIGTERM'), child => child.kill('SIGHUP'), child => child.stdout.destroy()]) {
    const s = await serve()
    assert.equal((await filesOf(s.state)).length, 4)
    end(s.child)
    // With nobody to hear it, it ends at the next thing it says.
    if (s.child.stdout.destroyed) s.tell({ claim: true })
    await ends(s.child.pid)
    assert.deepEqual(await filesOf(s.state), ['key'])
  }
  // The parent killed, and the server's input still open.
  const wrapped = await serve({ isWrapped: true })
  const pid = Number(wrapped.errors().trim())
  assert.equal(isAlive(pid), true)
  wrapped.child.kill('SIGKILL')
  await ends(pid)
  assert.deepEqual(await filesOf(wrapped.state), ['key'])
})

