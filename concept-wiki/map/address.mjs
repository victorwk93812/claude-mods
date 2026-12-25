// The doors the hub serves the page at: a socket for SSH, which no other user of
// the machine can get in front of, and the port, for Tailscale and a browser on
// the same machine.
import { rmSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { createServer } from 'node:http'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { listenAt, safeName } from './control.mjs'
import { farSide, isTailnetName } from './far.mjs'
import { isSame, readKey } from './key.mjs'
import { findRoutes } from './route.mjs'
import { folder } from './state.mjs'

const LOOK_MS = 5000
const FAR_PORT = 4748
const isLocal = host => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '')
const urlOf = port => `http://127.0.0.1:${port}/`

/** The name a request is made to; '' when it gives two, of which others could read either. */
function hostOf(request) {
  const [host = '', ...more] = request.headersDistinct.host ?? []
  return more.length ? '' : host
}

/** A port for this page on another computer, which may have a map of its own at the usual one. */
export const farPort = wanted => (wanted === FAR_PORT ? FAR_PORT + 1 : FAR_PORT)

/**
 * How another computer gets to the socket at `path`, at a `port` of its own: `ssh`, a
 * command; `config`, lines for its ~/.ssh/config; and `remote`, the address there.
 */
export function overSsh(path, port) {
  // ssh reads the path of a socket too: there `:` ends it, and `%` starts a name.
  const far = path.replace(/[\\:]/g, '\\$&').replaceAll('%', '%%')
  const isPlain = /^[\w./%@+=,-]+$/.test(far)
  const forward = isPlain ? `${port}:${far}` : `'${port}:${far.replaceAll("'", "'\\''")}'`
  const inFile = isPlain ? far : `"${far.replace(/[\\"]/g, '\\$&')}"`
  return {
    remote: urlOf(port),
    ssh: `ssh -L ${forward} ${hostname()}`,
    config: `Host ${hostname()}\n  LocalForward ${port} ${inFile}`,
  }
}

/**
 * `onChange` hears the page's address whenever that is found anew:
 *   local                   on this machine; `note` says why it won't last
 *   tailscale, tailnet      how the tailnet gets here (route.mjs) and the address there;
 *   serve                   the command that makes a route, where one can be made
 *   far, seen               whether SSH leads here: 'now', 'before', 'never' or 'unknown',
 *                           and when it last did
 *   remote, ssh, config     how it does, or could (overSsh); `sshNote` says why it goes
 *                           to the port
 *   relay, relayUse         the address in a tailnet at which the computer there hands
 *                           the page on, and whether that is used: 'now', 'before' or
 *                           'never'. A request gave the name: it is the person's own
 *                           computer for sure only with `isRelayMine`
 *   relayServe              the command for that computer
 * `noSocket` says why there is no socket for SSH, and is empty when there is to be one;
 * `portNote` why the port may be taken.
 */
export function openDoors({ wanted, path, noSocket, portNote, handler, onChange }) {
  // Servers by port: `wanted`, or while that is taken, one that is free.
  const ports = new Map()
  let browser
  let found = { state: 'off', routes: [], at: 0 }
  let looked = 0
  let looking
  const far = farSide({
    path: join(folder, `far-${safeName(hostname())}.json`),
    onChange: () => looked && isOpen() && onChange(addressNow()),
  })

  const portNow = () => (ports.has(wanted) ? wanted : [...ports.keys()][0])
  const isOpen = () => ports.size > 0

  function addressNow() {
    const here = far.now()
    const port = here.port || farPort(wanted)
    const isLasting = ports.has(wanted)
    return {
      local: urlOf(portNow()),
      tailscale: found.state,
      tailnet: found.state === 'on' ? found.routes[0].url : '',
      serve: isLasting && ['none', 'public'].includes(found.state) ? `sudo tailscale serve --bg --https=${found.at} http://127.0.0.1:${wanted}` : '',
      ...(browser
        ? {
            ...overSsh(path, port), far: here.far, seen: here.seen, sshNote: '',
            relay: here.relay, relayUse: here.relayUse, isRelayMine: here.isRelayMine,
            relayServe: `sudo tailscale serve --bg --https=${8000 + (port % 1000)} http://127.0.0.1:${port}`,
          }
        : {
            remote: urlOf(port),
            ssh: `ssh -L ${port}:127.0.0.1:${portNow()} ${hostname()}`,
            config: '', far: 'unknown', seen: 0, relay: '', relayUse: 'never', isRelayMine: false, relayServe: '',
            sshNote: `SSH has no socket here: ${noSocket}. The command goes to the port, so don't use it on a machine you share.`,
          }),
      note: isLasting ? '' : `${portNote || `Port ${wanted} is taken by something else`}, so this address lasts only for now.`,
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
    (looking ??= findRoutes(portNow()).then(now => {
      found = now
      looked = Date.now()
      looking = undefined
    }))

  /** Notes what a request by the socket tells of how it got there. */
  async function note(request) {
    const given = request.headers['x-concepts-token']
    if ('tailscale-funnel-request' in request.headers) return
    far.see(hostOf(request), given !== undefined && isSame(given, await readKey()))
  }

  return {
    isOpen,

    async openSocket() {
      // The hub's alone to remove: the one before is dead, or closed its own.
      rmSync(path, { force: true })
      await far.load()
      browser = createServer((request, response) => {
        note(request).catch(() => undefined)
        return handler(request, response)
      })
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

    /**
     * Whether a request is made to a name of this map's. By the socket that can be any
     * machine's in a tailnet: only the person's own SSH gets there, and theirs may be the
     * computer that hands the page on.
     */
    async knows(request) {
      const host = hostOf(request)
      if (request.socket.server === browser && isTailnetName(host)) return true
      const isKnown = () => isLocal(host) || found.routes.some(route => route.host === host)
      if (isKnown() || !isOpen()) return isKnown()
      if (looking) await looking
      else if (Date.now() - looked > LOOK_MS) {
        await look()
        if (isOpen()) onChange(addressNow())
      }
      return isKnown()
    },

    forgetRelay: far.forgetRelay,

    /** At once, so that it can be the last thing a process does. */
    close() {
      far.close()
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
