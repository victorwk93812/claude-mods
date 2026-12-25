// Serves the concept map on 127.0.0.1 and on a socket, for as long as its parent runs.
//   node server.mjs <.concepts folder> <port> [--wait]
// With --wait it takes the address only once it is free, else it claims it at once.
//
// Prints one JSON object to a line:
//   { address: { local, tailnet, remote, ssh, sshNote, key, note } } while served,
//   { address: null }                               while waiting
//   { open: id }                                    show a concept in the terminal
//   { ask: { id, question } }
//   { make: { job, title, quote, question, parent } }
// and reads:
//   { claim: true }
//   { id, state, reason, text }                     how an answer is going
//   { made: { job, id, isAsking, reason } }
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { basename, dirname, join, resolve as absolute } from 'node:path'
import { createInterface } from 'node:readline'

import { holdAddress } from './address.mjs'
import { placesIn } from './control.mjs'
import { ensureKey, folder as stateFolder, isSame, readKey } from './key.mjs'
import { slug } from './text.mjs'

const [folder, port, flag] = process.argv.slice(2)
const MAX_BODY = 16 * 1024
const MAX_BUSY = 3
const HEARD_MS = 10_000
const ANSWER_MS = 10 * 60_000
const TOO_MANY = `${MAX_BUSY} answers are being written already. Wait for one to finish.`

// A page that is open while another session takes the address over goes by these:
// `run` is this server, `place` its project, whose name two projects may share.
const run = randomBytes(12).toString('base64url')
const home = dirname(absolute(folder))
const place = createHash('sha256').update(home).digest('base64url').slice(0, 16)
const project = basename(home)

const beside = name => readFile(new URL(name, import.meta.url), 'utf8')
const shared = (await beside('./text.mjs')).replace(/^export /gm, '')
const page = (await beside('./index.html')).replace('/* __SHARED__ */', () => shared)
const say = value => process.stdout.write(`${JSON.stringify(value)}\n`)
const fail = error => {
  console.error(error.message)
  process.exit(1)
}
let key = await ensureKey().catch(fail)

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
      quote: text(node.quote),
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

// `partial` is the reply as far as it is written. It is kept here alone.
function setAsk(id, state, reason = '', partial = '') {
  clearTimeout(asks.get(id)?.timer)
  const ask = { state, reason, partial }
  const giveUp = (ms, why) => {
    ask.timer = setTimeout(() => setAsk(id, 'failed', why), ms)
    ask.timer.unref()
  }
  if (state === 'asked') giveUp(HEARD_MS, 'The session did not take the question.')
  if (state === 'answering') giveUp(ANSWER_MS, 'Nothing was heard for 10 minutes.')
  asks.set(id, ask)
}

// Concepts asked for and not yet made: what to do with each one's outcome.
const jobs = new Map()
const isFull = () => jobs.size + [...asks.values()].filter(isUnderWay).length >= MAX_BUSY

/** Has the session make a concept, or find it. Resolves { id } or { reason }. */
function make(wanted) {
  const job = randomBytes(9).toString('base64url')
  return new Promise(resolve => {
    const timer = setTimeout(() => jobs.get(job)({ reason: 'The session did not take it.' }), HEARD_MS)
    jobs.set(job, outcome => {
      clearTimeout(timer)
      jobs.delete(job)
      resolve(outcome)
    })
    say({ make: { job, ...wanted } })
  })
}

async function claim() {
  key = await ensureKey().catch(fail)
  address.claim()
}

function hear(said) {
  if (said.claim === true) return claim()
  if (said.made) {
    const { job, id, isAsking, reason } = said.made
    if (isAsking === true && text(id)) setAsk(id, 'asked')
    return jobs.get(job)?.(text(id) ? { id } : { reason: text(reason).slice(0, 300) || 'It could not be made.' })
  }
  const { id, state, reason } = said
  if (!asks.has(id) || !['answering', 'saved', 'failed'].includes(state)) return
  setAsk(id, state, text(reason).slice(0, 300), state === 'answering' ? text(said.text) : '')
}

const orders = createInterface({ input: process.stdin })
orders.on('close', () => process.exit(0))
orders.on('line', line => {
  try {
    hear(JSON.parse(line))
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

function fieldsOf(raw) {
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const SAFE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }

async function answer(request, response) {
  const reply = (status, body = '', type = 'text/plain; charset=utf-8', more = {}) =>
    response.writeHead(status, { 'content-type': type, ...SAFE, ...more }).end(body)
  const json = value => reply(200, JSON.stringify(value), 'application/json')

  if ('tailscale-funnel-request' in request.headers || !(await address.knows(request.headers.host))) {
    return reply(403, 'forbidden')
  }
  const url = new URL(request.url, 'http://127.0.0.1')
  const route = `${request.method} ${url.pathname}`

  // Served to anyone, so there is nothing in it but the program.
  if (route === 'GET /') {
    const nonce = randomBytes(16).toString('base64')
    return reply(200, page.replaceAll('__NONCE__', nonce), 'text/html; charset=utf-8', {
      'content-security-policy': `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    })
  }

  // A header another site can't set without asking, which nothing here allows.
  // The key is read each time, so a new one counts at once.
  if (!isSame(request.headers['x-concepts-token'], await readKey())) return reply(401, 'not signed in')
  if (route === 'GET /data') return json({ run, place, project, nodes: [...(await graph()).values()] })

  if (request.headers['x-concepts-run'] !== run) return reply(412, 'Another session answers here now.')
  const nodes = await graph()
  const missing = () => reply(404, 'no such concept')
  const id = url.searchParams.get('id') ?? ''

  if (route === 'GET /chat') {
    if (!nodes.has(id)) return missing()
    // Before the note is read, so an answer called saved is in what follows.
    const { state = '', reason = '', partial = '' } = asks.get(id) ?? {}
    const all = await turns(id)
    const version = createHash('sha256').update(JSON.stringify(all)).digest('base64url').slice(0, 16)
    const isNew = url.searchParams.get('have') !== version
    return json({ version, turns: isNew ? all : null, state, reason, partial })
  }
  if (route === 'POST /open') {
    if (!nodes.has(id)) return missing()
    say({ open: id })
    return reply(204)
  }
  if (route !== 'POST /ask' && route !== 'POST /new') return reply(404, 'not found')

  const raw = await body(request)
  if (raw === undefined) return reply(413, 'That is too long.', undefined, { connection: 'close' })
  const fields = fieldsOf(raw)
  const question = text(fields.question).trim()

  if (route === 'POST /ask') {
    const asked = text(fields.id)
    if (!nodes.has(asked)) return missing()
    if (!question) return reply(400, 'Write a question first.')
    if (isUnderWay(asks.get(asked))) return reply(409, 'Still answering the last question here.')
    if (isFull()) return reply(429, TOO_MANY)
    setAsk(asked, 'asked')
    say({ ask: { id: asked, question } })
    return reply(202)
  }

  const title = text(fields.title).replace(/\s+/g, ' ').trim()
  const parent = text(fields.parent)
  if (!slug(title)) return reply(400, 'Give it a title first.')
  if (title.length > 80) return reply(400, 'That title is too long.')
  if (parent && !nodes.has(parent)) return missing()
  if (isFull()) return reply(429, TOO_MANY)
  const made = await make({ title, quote: text(fields.quote).trim(), question, parent })
  return made.id ? json({ id: made.id }) : reply(503, made.reason)
}

// ssh reads the path of a socket too: there `:` ends it, and `%` starts a name.
function sshTo(path, from) {
  const forward = `${from}:${path.replace(/[\\:]/g, '\\$&').replaceAll('%', '%%')}`
  const isPlain = /^[\w./:%@+=,-]+$/.test(forward)
  return `ssh -L ${isPlain ? forward : `'${forward.replaceAll("'", "'\\''")}'`} ${hostname()}`
}

const address = holdAddress({
  wanted: Number(port),
  places: placesIn(stateFolder, hostname()),
  handler: (request, response) =>
    answer(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(503, SAFE)
      response.end('try again')
    }),
  onChange: at => {
    if (!at) return say({ address: null })
    const { socket, ...shown } = at
    const from = new URL(at.remote).port
    const ssh = socket ? sshTo(socket, from) : `ssh -L ${from}:127.0.0.1:${from} ${hostname()}`
    say({ address: { ...shown, key, ssh } })
  },
  onFailure: fail,
})

process.on('exit', address.close)
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(0))

if (flag === '--wait') address.wait()
else address.claim()

const parent = process.ppid
setInterval(async () => {
  if (process.ppid !== parent) process.exit(0)
  const now = await ensureKey().catch(() => key)
  if (now === key) return
  key = now
  address.tell()
}, 2000).unref()
process.stdout.on('error', () => process.exit(0))
