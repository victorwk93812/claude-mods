// The control socket: whoever has it holds the map's address, on this machine
// and for this user. It is in a folder only the user can enter, so what comes in
// on it needs no proof. The browser never gets to it.
//
// One line of JSON goes each way: { release: true }, answered { released: true }.
//
// A socket's file outlives a crash, so a dead one has to be cleared away without
// ever clearing a live one that took its place a moment ago. Hence:
// - The place is a folder, `holder-<machine>`, with the holder's socket in it.
// - A socket is made and listening in a folder of its own, which is then renamed
//   to the place. That fails while the place has anything in it, so of any number
//   of sessions one gets in.
// - What is in the place has listened before it got there, so one that refuses a
//   connection is dead for good, and may go.
// - Its name is random and never used again, so removing it by name, however late,
//   can't hit another session's socket.
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import { rmdirSync, rmSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'

const REPLY_MS = 2500
const LEFT_OVER_MS = 60_000
// What fits in a socket's address with the zero that ssh ends it with. Node may
// cut a longer path short and say nothing.
const MAX_PATH = process.platform === 'linux' ? 107 : 103

/** The machine's name for use in a file's. Two names never become one. */
export function safeName(machine) {
  if (/^[\w.-]{1,24}$/.test(machine)) return machine
  const mark = createHash('sha256').update(machine).digest('hex').slice(0, 8)
  return `${machine.replace(/[^\w.-]/g, '-').slice(0, 15)}-${mark}`
}

/** Where this machine's sockets go in `folder`; `why` says why there can be none. */
export function placesIn(folder, machine) {
  const name = safeName(machine)
  const places = { folder, holder: join(folder, `holder-${name}`), draft: `.${name}~`, browser: join(folder, `map-${name}.sock`) }
  const longest = join(folder, `${places.draft}${newId()}`, newId())
  const size = Math.max(...[longest, places.browser].map(path => Buffer.byteLength(path)))
  const why =
    process.platform === 'win32' ? 'Windows has none that Node can use'
    : size > MAX_PATH ? `the path of ${folder} is ${size - MAX_PATH} bytes too long for one`
    : ''
  return { ...places, why }
}

const newId = () => randomBytes(6).toString('base64url')

/** Resolves once `server` listens at `path`, for this user alone. */
export async function listenAt(server, path) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(path, resolve))
  await chmod(path, 0o600)
}

/** The first line said on a connection: undefined when it closes, null when it is slow. */
function firstLine(connection) {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      resolve(null)
      connection.destroy()
    }, REPLY_MS)
    let said = ''
    connection.setEncoding('utf8')
    connection.on('error', () => undefined)
    connection.on('close', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    connection.on('data', piece => {
      said += piece
      const end = said.indexOf('\n')
      if (end < 0) return said.length < 1000 || connection.destroy()
      clearTimeout(timer)
      try {
        resolve(JSON.parse(said.slice(0, end)))
      } catch {
        connection.destroy()
      }
    })
  })
}

// Only a refusal is a sign of death: a holder may be stopped, or overrun.
const isDead = path =>
  new Promise(resolve => {
    const trying = connect(path)
    const done = is => {
      trying.destroy()
      resolve(is)
    }
    trying.on('connect', () => done(false))
    trying.on('error', error => done(['ECONNREFUSED', 'ENOTSOCK', 'ENOENT'].includes(error.code)))
  })

const namesIn = folder =>
  readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })

/** The living socket in a holder's folder, once the dead ones are cleared away. */
async function livingIn(folder) {
  for (const name of await namesIn(folder)) {
    const path = join(folder, name)
    if (!(await isDead(path))) return path
    await rm(path, { force: true })
  }
  return undefined
}

/** `onRelease` gives up all that hangs on the address, and then closes this. */
export function controlSocket({ folder, holder, draft }, onRelease) {
  let held
  let trying

  async function hear(connection) {
    const said = await firstLine(connection)
    if (said?.release !== true) return connection.destroy()
    await onRelease()
    connection.end('{"released":true}\n')
  }

  // A session killed on its way to the place leaves its own folder behind.
  async function clearDrafts() {
    for (const name of await namesIn(folder)) {
      if (!name.startsWith(draft)) continue
      const path = join(folder, name)
      const { mtimeMs } = await stat(path)
      if (Date.now() - mtimeMs > LEFT_OVER_MS && !(await livingIn(path))) await rmdir(path)
    }
  }

  const self = {
    isHeld: () => held !== undefined,

    /** Whether its file is still there for others to find. */
    isInPlace: () => stat(held.path).then(() => true, () => false),

    /** Takes the socket unless a living session has it. */
    async take() {
      if (await livingIn(holder)) return false
      const id = newId()
      trying = { server: createServer(hear), own: join(folder, `${draft}${id}`), path: join(holder, id) }
      try {
        await mkdir(trying.own, { mode: 0o700 })
        await listenAt(trying.server, join(trying.own, id))
        await rename(trying.own, holder)
        // Cleared of its socket on the way, the folder would hold nothing.
        await stat(trying.path)
      } catch (error) {
        self.close()
        if (['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) return false
        throw error
      }
      held = trying
      trying = undefined
      await clearDrafts().catch(() => undefined)
      return true
    },

    /** Asks the holder to let go. False when it is there and says nothing. */
    async ask() {
      const path = await livingIn(holder)
      if (!path) return true
      const connection = connect(path, () => connection.write('{"release":true}\n'))
      const said = await firstLine(connection)
      connection.destroy()
      return said !== null
    },

    /** At once, so that it can be the last thing a process does. */
    close() {
      const one = held ?? trying
      held = trying = undefined
      if (!one) return
      one.server.close()
      rmSync(one.own, { recursive: true, force: true })
      rmSync(one.path, { force: true })
      try {
        rmdirSync(holder)
      } catch {
        // Gone, or another session's by now.
      }
    },
  }
  return self
}
