// Serves the concept map on 127.0.0.1, for as long as its parent runs.
//   node server.mjs <.concepts folder> [--tailnet]
// Prints one JSON object to a line: { url, ssh } once up, { tailnet: { url, note } }
// as that changes, { open: id } to show a concept in the terminal, and
// { ask: { id, question } }. Reads { id, state, reason } lines about each ask.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import { publish } from './tailnet.mjs'
import { slug } from './text.mjs'

const [folder, flag] = process.argv.slice(2)
const WANTED_PORT = 4747
const MAX_BODY = 16 * 1024
const HEARD_MS = 10_000
const ANSWER_MS = 10 * 60_000
const token = randomBytes(24).toString('base64url')
const beside = name => readFile(new URL(name, import.meta.url), 'utf8')
const shared = (await beside('./text.mjs')).replace(/^export /gm, '')
const page = (await beside('./index.html')).replace('/* __SHARED__ */', () => shared)
const say = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const isToken = given => {
  const a = Buffer.from(String(given ?? ''))
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

// A page elsewhere can point its own name at 127.0.0.1; its Host gives it away.
let tailnetHost = ''
const isKnownHost = host =>
  /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '') || (tailnetHost !== '' && host === tailnetHost)

const text = value => (typeof value === 'string' ? value : '')
const strings = value => (Array.isArray(value) ? value.filter(one => typeof one === 'string') : [])
const number = value => (Number.isFinite(value) ? value : 0)

// The folder may come with a repository, so its ids name files only when they
// are plain slugs, as in cleanNode in hooks/graph.ts.
async function graph() {
  let raw
  try {
    raw = JSON.parse(await readFile(join(folder, 'graph.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return new Map()
    throw error
  }
  const kept = new Map()
  for (const node of Object.values(raw?.nodes ?? {})) {
    const id = text(node?.id)
    if (!id || slug(id) !== id) continue
    kept.set(id, {
      id,
      title: text(node.title) || id,
      aliases: strings(node.aliases),
      parent: text(node.parent),
      related: strings(node.related),
      summary: text(node.summary),
      open: strings(node.open),
      isUnclear: node.isUnclear === true,
      visited: number(node.visited),
      questions: number(node.questions),
      lastQuestion: text(node.lastQuestion),
      due: node.review && typeof node.review === 'object' ? number(node.review.due) : null,
    })
  }
  return kept
}

// The turns of a note, as parseNode in hooks/store.ts reads them.
async function turns(id) {
  let file
  try {
    file = await readFile(join(folder, 'nodes', `${id}.md`), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const parts = file.split(/^<!-- concept-wiki:(user|assistant) (chat|dig) (\S+) -->\n/m)
  const found = []
  for (let i = 1; i + 3 < parts.length; i += 4) {
    found.push({ role: parts[i], kind: parts[i + 1], text: parts[i + 3].replace(/^### .*\n\n?/, '').trim() })
  }
  return found
}

// How the last question asked from the page is going, by concept id.
const asks = new Map()
const isUnderWay = ask => ask?.state === 'asked' || ask?.state === 'answering'

function setAsk(id, state, reason = '') {
  clearTimeout(asks.get(id)?.timer)
  const ask = { state, reason }
  const giveUp = (ms, why) => {
    ask.timer = setTimeout(() => setAsk(id, 'failed', why), ms)
    ask.timer.unref()
  }
  if (state === 'asked') giveUp(HEARD_MS, 'The session did not take the question.')
  if (state === 'answering') giveUp(ANSWER_MS, 'No answer came within 10 minutes.')
  asks.set(id, ask)
}

const orders = createInterface({ input: process.stdin })
orders.on('close', () => process.exit(0))
orders.on('line', line => {
  try {
    const { id, state, reason } = JSON.parse(line)
    if (asks.has(id) && ['answering', 'saved', 'failed'].includes(state)) setAsk(id, state, text(reason).slice(0, 300))
  } catch {
    // Not a line this server knows.
  }
})

/** The request's body as text; undefined when it is over the limit. */
function body(request) {
  return new Promise((resolve, reject) => {
    let pieces = []
    let size = 0
    request.on('data', piece => {
      size += piece.length
      if (size <= MAX_BODY) return pieces.push(piece)
      // The rest is read and dropped, so that the refusal still gets through.
      pieces = []
      resolve(undefined)
    })
    request.on('end', () => resolve(Buffer.concat(pieces).toString('utf8')))
    request.on('error', reject)
  })
}

function question(raw) {
  try {
    const { id, question } = JSON.parse(raw)
    return { id: text(id), question: text(question).trim() }
  } catch {
    return { id: '', question: '' }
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
    if (!isKnownHost(request.headers.host) || 'tailscale-funnel-request' in request.headers) return reply(403, 'text/plain', 'forbidden')
    const url = new URL(request.url, 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/') {
      if (!isToken(url.searchParams.get('t'))) return reply(403, 'text/plain', 'Open the link from the Concepts pane.')
      const nonce = randomBytes(16).toString('base64')
      return reply(200, 'text/html; charset=utf-8', page.replaceAll('__NONCE__', nonce), {
        'content-security-policy': `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      })
    }
    // A header another site can't set without asking, which nothing here allows.
    if (!isToken(request.headers['x-concepts-token'])) return reply(403, 'text/plain', 'forbidden')
    const json = (status, value) => reply(status, 'application/json', JSON.stringify(value))
    const missing = () => reply(404, 'text/plain', 'no such concept')
    if (request.method === 'GET' && url.pathname === '/data') return json(200, [...(await graph()).values()])
    if (request.method === 'GET' && url.pathname === '/chat') {
      const id = url.searchParams.get('id') ?? ''
      if (!(await graph()).has(id)) return missing()
      // Before the note is read, so an answer called saved is in what follows.
      const { state = '', reason = '' } = asks.get(id) ?? {}
      return json(200, { turns: await turns(id), state, reason })
    }
    if (request.method === 'POST' && url.pathname === '/open') {
      const id = url.searchParams.get('id') ?? ''
      if (!(await graph()).has(id)) return missing()
      say({ open: id })
      return reply(204, 'text/plain', '')
    }
    if (request.method === 'POST' && url.pathname === '/ask') {
      const raw = await body(request)
      if (raw === undefined) return reply(413, 'text/plain', 'That question is too long.', { connection: 'close' })
      const asked = question(raw)
      if (!(await graph()).has(asked.id)) return missing()
      if (!asked.question) return reply(400, 'text/plain', 'Write a question first.')
      if (isUnderWay(asks.get(asked.id))) return reply(409, 'text/plain', 'Still answering the last question here.')
      setAsk(asked.id, 'asked')
      say({ ask: asked })
      return reply(202, 'text/plain', '')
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
  if (flag !== '--tailnet') return
  void publish(port, ({ host, note }) => {
    tailnetHost = host
    say({ tailnet: { url: host && `https://${host}/?t=${token}`, note } })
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
