// Serves the concept map to this machine only, for as long as its parent runs.
// Prints one JSON object to a line: { url, ssh } once up, { open } on a click.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { hostname } from 'node:os'
import { join } from 'node:path'

const folder = process.argv[2]
const WANTED_PORT = 4747
const token = randomBytes(24).toString('base64url')
const page = await readFile(new URL('./index.html', import.meta.url), 'utf8')
const say = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const isToken = given => {
  const a = Buffer.from(String(given ?? ''))
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

// A page elsewhere can point its own name at 127.0.0.1; its Host gives it away.
const isLocalHost = host => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '')

async function graph() {
  try {
    return JSON.parse(await readFile(join(folder, 'graph.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, nodes: {} }
    throw error
  }
}

const server = createServer(async (request, response) => {
  const reply = (status, type, body, more = {}) =>
    response
      .writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        ...more,
      })
      .end(body)
  try {
    if (!isLocalHost(request.headers.host)) return reply(403, 'text/plain', 'forbidden')
    const url = new URL(request.url, 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/') {
      if (!isToken(url.searchParams.get('t'))) return reply(403, 'text/plain', 'Open the link from the Concepts pane.')
      const nonce = randomBytes(16).toString('base64')
      return reply(200, 'text/html; charset=utf-8', page.replaceAll('__NONCE__', nonce), {
        'content-security-policy': `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
      })
    }
    // A header another site can't set without asking, which nothing here allows.
    if (!isToken(request.headers['x-concepts-token'])) return reply(403, 'text/plain', 'forbidden')
    if (request.method === 'GET' && url.pathname === '/data') {
      return reply(200, 'application/json', JSON.stringify(await graph()))
    }
    if (request.method === 'POST' && url.pathname === '/open') {
      const id = url.searchParams.get('id') ?? ''
      if (!Object.hasOwn((await graph()).nodes ?? {}, id)) return reply(404, 'text/plain', 'no such concept')
      say({ open: id })
      return reply(204, 'text/plain', '')
    }
    return reply(404, 'text/plain', 'not found')
  } catch {
    return reply(503, 'text/plain', 'try again')
  }
})

server.on('listening', () => {
  const { port } = server.address()
  say({
    url: `http://127.0.0.1:${port}/?t=${token}`,
    ssh: `ssh -L ${port}:127.0.0.1:${port} ${hostname()}`,
  })
})
server.on('error', error => {
  if (error.code === 'EADDRINUSE' && !server.listening) return server.listen(0, '127.0.0.1')
  console.error(error.message)
  process.exit(1)
})
server.listen(WANTED_PORT, '127.0.0.1')

const parent = process.ppid
setInterval(() => {
  if (process.ppid !== parent) process.exit(0)
}, 2000).unref()
process.stdout.on('error', () => process.exit(0))
