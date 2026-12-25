// Which session answers at the map's address, and by what names it is reached.
//
// The holder of the control socket serves the map at two doors: a socket for SSH,
// which no other user of the machine can get in front of, and the port, for
// Tailscale and a browser on the same machine.
import { rmSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { createServer } from 'node:http'

import { controlSocket, listenAt } from './control.mjs'
import { findRoutes } from './route.mjs'

const RETRY_MS = 2000
const YIELD_MS = 5000
const LOOK_MS = 5000
const MAX_ASKS = 20
const isLocal = host => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '')
const urlOf = port => `http://127.0.0.1:${port}/`

/**
 * Holds the address, or waits for it. `onChange` hears
 * { local, tailnet, remote, socket, note, sshNote } while the map is served, and
 * undefined while not. `remote` is the address at the far end of SSH; `socket` is
 * empty where SSH has to go to the port, and `sshNote` says why.
 */
export function holdAddress({ wanted, places, handler, onChange, onFailure }) {
  // Servers by port: `wanted`, or while that is taken, one that is free.
  const ports = new Map()
  let browser
  let noSocket = places.why
  let isSilent = false
  let routes = []
  let looked = 0
  let looking
  let timer
  let queue = Promise.resolve()
  // One step at a time, a release among them.
  const inTurn = work => {
    queue = queue.then(work).catch(onFailure)
    return queue
  }

  const portNow = () => (ports.has(wanted) ? wanted : [...ports.keys()][0])
  const isServed = () => ports.size > 0

  function noteNow() {
    if (ports.has(wanted)) return ''
    const why = isSilent ? "Another of your sessions has the address and doesn't answer" : `Port ${wanted} is taken by something else`
    return `${why}, so this address lasts only for this session.`
  }

  function sshNow() {
    if (browser) return { remote: urlOf(wanted), socket: places.browser, sshNote: '' }
    const why = noSocket || "another of your sessions has it and doesn't answer"
    return {
      remote: urlOf(portNow()),
      socket: '',
      sshNote: `SSH has no socket here: ${why}. The command goes to the port, so don't use it on a machine you share.`,
    }
  }

  const tell = () =>
    onChange(isServed() ? { local: urlOf(portNow()), tailnet: routes[0]?.url ?? '', note: noteNow(), ...sshNow() } : undefined)

  // All at once, and the control socket last: whoever has that may bind the rest.
  function drop() {
    for (const server of [...ports.values(), browser]) {
      if (!server) continue
      server.close()
      setTimeout(() => server.closeAllConnections(), 500).unref()
    }
    ports.clear()
    browser = undefined
    control.close()
  }

  const control = controlSocket(places, () =>
    inTurn(() => {
      if (!control.isHeld()) return
      drop()
      tell()
      next(YIELD_MS)
    }),
  )

  const bind = port =>
    new Promise((resolve, reject) => {
      const server = createServer(handler)
      server.on('error', error => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)))
      server.listen(port, '127.0.0.1', () => {
        ports.set(server.address().port, server)
        resolve(true)
      })
    })

  async function takeControl(isAsked) {
    if (await control.take()) return true
    if (!isAsked) return false
    // Another session that wants it can be quicker, and is asked in its turn.
    for (let asks = 0; asks < MAX_ASKS && (await control.ask()); asks++) {
      if (await control.take()) return true
    }
    return false
  }

  async function openSockets(isAsked) {
    // Someone may have emptied the folder.
    if (control.isHeld() && browser) {
      const isThere = await access(places.browser).then(() => true, () => false)
      if (isThere && (await control.isInPlace())) return
      drop()
    }
    const isHolder = await takeControl(isAsked)
    isSilent = isAsked ? !isHolder : isSilent && !isHolder
    if (!isHolder) return
    // The holder's alone to remove: the one before is dead, or closed its own.
    rmSync(places.browser, { force: true })
    browser = createServer(handler)
    await listenAt(browser, places.browser)
  }

  /** Gets what can be had now. Unless `isAsked`, it leaves other sessions alone. */
  async function settle(isAsked) {
    clearTimeout(timer)
    const before = `${portNow()} ${!!browser}`
    if (isAsked) noSocket = places.why
    if (!noSocket) {
      try {
        await openSockets(isAsked)
      } catch (error) {
        noSocket = `it can't be made in ${places.folder} (${error.code ?? error.message})`
        browser?.close()
        browser = undefined
        control.close()
      }
    }
    // Without sockets, whoever has the port is the holder.
    if (!ports.has(wanted) && (browser || isServed() || isAsked || noSocket)) {
      if (!(await bind(wanted)) && !isServed() && (browser || isAsked)) await bind(0)
    }
    next(RETRY_MS)
    if (isServed() && (isAsked || before !== `${portNow()} ${!!browser}`)) announce().catch(onFailure)
  }

  function next(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => inTurn(() => settle(false)), ms)
  }

  const look = () =>
    (looking ??= findRoutes(portNow()).then(found => {
      routes = found
      looked = Date.now()
      looking = undefined
    }))

  // Not in turn, as Tailscale can be slow and another session may be asking.
  async function announce() {
    routes = []
    await looking
    if (!isServed()) return
    await look()
    if (isServed()) tell()
  }

  return {
    tell,
    wait: () => {
      tell()
      next(0)
    },
    claim: () => inTurn(() => settle(true)),
    /** Lets everything go, at once. */
    close: drop,
    async knows(host) {
      const isKnown = () => isLocal(host) || routes.some(route => route.host === host)
      if (isKnown() || !isServed()) return isKnown()
      if (looking) await looking
      else if (Date.now() - looked > LOOK_MS) {
        await look()
        tell()
      }
      return isKnown()
    },
  }
}
