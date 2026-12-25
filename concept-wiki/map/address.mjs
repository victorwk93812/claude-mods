// Which session answers at the map's one port, and by what names it is reached.
import { randomBytes } from 'node:crypto'
import { createServer, request } from 'node:http'

import { isSame, proofOf, readKey } from './key.mjs'
import { findRoutes } from './route.mjs'

const RETRY_MS = 2000
const YIELD_MS = 5000
const LOOK_MS = 5000
const isLocal = host => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const random = () => randomBytes(24).toString('base64url')

/** A request to whatever holds the port. Undefined when it is slow, or says too much. */
function askHolder(port, method, path, headers = {}) {
  return new Promise(resolve => {
    const sending = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, reply => {
      let body = ''
      reply.setEncoding('utf8')
      reply.on('data', piece => {
        body += piece
        if (body.length > 1000) sending.destroy()
      })
      reply.on('end', () => resolve({ status: reply.statusCode, body }))
    })
    const timer = setTimeout(() => sending.destroy(), 1500)
    sending.on('error', () => resolve(undefined))
    sending.on('close', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    sending.end()
  })
}

/**
 * Holds `wanted` on 127.0.0.1, or waits for it. `onChange` hears
 * { local, tailnet, note } while the map is served, and undefined while not.
 */
export function holdAddress({ wanted, handler, onChange, onFailure }) {
  let current
  let note = ''
  let routes = []
  let looked = 0
  let looking
  let timer
  let challenge = random()
  let queue = Promise.resolve()
  // One claim or attempt at a time.
  const inTurn = work => {
    queue = queue.then(work).catch(onFailure)
    return queue
  }

  const tell = () =>
    onChange(current && { local: `http://127.0.0.1:${current.port}/`, tailnet: routes[0]?.url ?? '', note })

  function drop(held) {
    held.server.close()
    setTimeout(() => held.server.closeAllConnections(), 500)
  }

  const bind = port =>
    new Promise((resolve, reject) => {
      const server = createServer(handler)
      server.on('error', error => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)))
      server.listen(port, '127.0.0.1', () => {
        if (current) drop(current)
        current = { server, port: server.address().port }
        resolve(true)
      })
    })

  const look = () =>
    (looking ??= findRoutes(current.port).then(found => {
      routes = found
      looked = Date.now()
      looking = undefined
    }))

  async function serve(why = '') {
    note = why
    routes = []
    await looking
    if (!current) return
    await look()
    tell()
  }

  // The port may be another program's, so neither side sends the key: each
  // proves it knows it. The proof names the port, so one got elsewhere is no use.
  async function letGo() {
    const key = await readKey()
    if (!key) return false
    const mine = random()
    const said = await askHolder(wanted, 'GET', `/holder?n=${mine}`)
    let holder
    try {
      holder = JSON.parse(said.body)
    } catch {
      return false
    }
    if (!isSame(holder?.proof, proofOf(key, 'holder', wanted, mine))) return false
    const proof = proofOf(key, 'release', wanted, String(holder.challenge))
    return (await askHolder(wanted, 'POST', '/release', { 'x-concepts-proof': proof }))?.status === 204
  }

  async function take() {
    if (await bind(wanted)) return true
    // Another session that was waiting can be quicker, and is asked in its turn.
    for (let tries = 0; tries < 3; tries++) {
      if (!(await letGo())) return false
      for (let i = 0; i < 40; i++) {
        if (await bind(wanted)) return true
        await sleep(25)
      }
    }
    return false
  }

  function wait(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => inTurn(async () => {
      if (current) return
      if (await bind(wanted)) await serve()
      else wait(RETRY_MS)
    }), ms)
  }

  return {
    tell,
    wait: () => {
      tell()
      wait(0)
    },
    claim: () =>
      inTurn(async () => {
        clearTimeout(timer)
        if (current?.port === wanted || (await take())) return serve()
        if (!current) await bind(0)
        return serve(`Port ${wanted} is taken by something else, so this address lasts only for this session.`)
      }),
    async knows(host) {
      const isKnown = () => isLocal(host) || routes.some(route => route.host === host)
      if (isKnown() || !current) return isKnown()
      if (looking) await looking
      else if (Date.now() - looked > LOOK_MS) {
        await look()
        tell()
      }
      return isKnown()
    },
    /** What another session's `letGo` asks for; undefined for any other request. */
    async answer({ method, headers }, url) {
      if (!isLocal(headers.host) || !current) return undefined
      const { port } = current
      if (method === 'GET' && url.pathname === '/holder') {
        const key = await readKey()
        const asked = url.searchParams.get('n') ?? ''
        if (!key || asked.length > 64) return undefined
        return { status: 200, body: JSON.stringify({ proof: proofOf(key, 'holder', port, asked), challenge }) }
      }
      if (method === 'POST' && url.pathname === '/release') {
        const key = await readKey()
        if (!key || port !== wanted || !isSame(headers['x-concepts-proof'], proofOf(key, 'release', port, challenge))) {
          return { status: 403, body: 'forbidden' }
        }
        challenge = random()
        const after = () => {
          if (!current) return
          drop(current)
          current = undefined
          tell()
          wait(YIELD_MS)
        }
        return { status: 204, body: '', after }
      }
      return undefined
    },
  }
}
