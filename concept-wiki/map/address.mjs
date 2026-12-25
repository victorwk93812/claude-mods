// The doors the hub serves the page at: a socket for SSH, which no other user of
// the machine can get in front of, and the port, for Tailscale and a browser on
// the same machine.
import { rmSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { createServer } from 'node:http'
import { hostname } from 'node:os'

import { listenAt } from './control.mjs'
import { findRoutes } from './route.mjs'

const LOOK_MS = 5000
const isLocal = host => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '')
const urlOf = port => `http://127.0.0.1:${port}/`

// ssh reads the path of a socket too: there `:` ends it, and `%` starts a name.
function sshTo(path, port) {
  const forward = `${port}:${path.replace(/[\\:]/g, '\\$&').replaceAll('%', '%%')}`
  const isPlain = /^[\w./:%@+=,-]+$/.test(forward)
  return `ssh -L ${isPlain ? forward : `'${forward.replaceAll("'", "'\\''")}'`} ${hostname()}`
}

/**
 * `onChange` hears { local, tailnet, remote, ssh, sshNote, note } whenever that is
 * found anew. `remote` is the address at the far end of `ssh`. `noSocket` says why
 * there is no socket for SSH, and is empty when there is to be one; `portNote` why
 * the port may be taken.
 */
export function openDoors({ wanted, path, noSocket, portNote, handler, onChange }) {
  // Servers by port: `wanted`, or while that is taken, one that is free.
  const ports = new Map()
  let browser
  let routes = []
  let looked = 0
  let looking

  const portNow = () => (ports.has(wanted) ? wanted : [...ports.keys()][0])
  const isOpen = () => ports.size > 0

  function addressNow() {
    const port = browser ? wanted : portNow()
    return {
      local: urlOf(portNow()),
      tailnet: routes[0]?.url ?? '',
      remote: urlOf(port),
      ssh: browser ? sshTo(path, port) : `ssh -L ${port}:127.0.0.1:${port} ${hostname()}`,
      sshNote: browser ? '' : `SSH has no socket here: ${noSocket}. The command goes to the port, so don't use it on a machine you share.`,
      note: ports.has(wanted) ? '' : `${portNote || `Port ${wanted} is taken by something else`}, so this address lasts only for now.`,
    }
  }

  const bind = port =>
    new Promise((resolve, reject) => {
      const server = createServer(handler)
      server.on('error', error => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)))
      server.listen(port, '127.0.0.1', () => {
        ports.set(server.address().port, server)
        resolve(true)
      })
    })

  const look = () =>
    (looking ??= findRoutes(portNow()).then(found => {
      routes = found
      looked = Date.now()
      looking = undefined
    }))

  return {
    isOpen,

    async openSocket() {
      // The hub's alone to remove: the one before is dead, or closed its own.
      rmSync(path, { force: true })
      browser = createServer(handler)
      await listenAt(browser, path)
    },
    isSocketThere: () => access(path).then(() => true, () => false),

    /** Tries for the port, or `orAnother` while that is taken. True when one was opened. */
    async openPort(orAnother) {
      if (ports.has(wanted)) return false
      return (await bind(wanted)) || (!isOpen() && orAnother && (await bind(0)))
    },

    /** Looks for a route anew. Tailscale can be slow, so nobody should wait for this. */
    async announce() {
      await looking
      if (isOpen()) await look()
      if (isOpen()) onChange(addressNow())
    },

    async knows(host) {
      const isKnown = () => isLocal(host) || routes.some(route => route.host === host)
      if (isKnown() || !isOpen()) return isKnown()
      if (looking) await looking
      else if (Date.now() - looked > LOOK_MS) {
        await look()
        if (isOpen()) onChange(addressNow())
      }
      return isKnown()
    },

    /** At once, so that it can be the last thing a process does. */
    close() {
      for (const server of [...ports.values(), browser]) {
        if (!server) continue
        server.close()
        setTimeout(() => server.closeAllConnections(), 500).unref()
      }
      ports.clear()
      browser = undefined
    },
  }
}
