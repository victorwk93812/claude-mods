// Lines of JSON, both ways: over a socket, or between two parts of one process.
// Every line is given as an object; one that makes no sense is an empty object.
import { connect } from 'node:net'

export const REPLY_MS = 2500
// Enough to say who one is. A member may then send whole answers.
const MAX_FIRST = 64 * 1024
const MAX_LINE = 16 * 1024 * 1024

function parsed(line) {
  try {
    const value = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

/** One end's ears. Lines wait until somebody listens. */
function ears() {
  const waiting = []
  const closers = []
  let hear
  let isClosed = false
  return {
    give: line => (hear ? hear(line) : waiting.push(line)),
    shut() {
      if (isClosed) return
      isClosed = true
      for (const tell of closers) tell()
    },
    onLine(listener) {
      hear = listener
      while (hear === listener && waiting.length) hear(waiting.shift())
    },
    onClose: listener => (isClosed ? listener() : closers.push(listener)),
    /** The next line: undefined when the channel closes instead, null when it is slow. */
    first(ms = REPLY_MS) {
      return new Promise(resolve => {
        const done = line => {
          clearTimeout(timer)
          hear = undefined
          resolve(line)
        }
        const timer = setTimeout(() => done(null), ms)
        this.onLine(done)
        this.onClose(() => done(undefined))
      })
    },
  }
}

export function channelOver(socket) {
  const { give, shut, ...listening } = ears()
  let limit = MAX_FIRST
  let rest = []
  let size = 0
  socket.setEncoding('utf8')
  socket.on('error', () => undefined)
  socket.on('close', shut)
  socket.on('data', piece => {
    const lines = piece.split('\n')
    for (const [i, part] of lines.entries()) {
      size += part.length
      if (size > limit) return socket.destroy()
      rest.push(part)
      if (i === lines.length - 1) return
      const line = rest.join('')
      rest = []
      size = 0
      give(parsed(line))
    }
  })
  return {
    ...listening,
    send: value => socket.writable && socket.write(`${JSON.stringify(value)}\n`),
    /** Takes long lines from now on. */
    trust: () => { limit = MAX_LINE },
    close() {
      socket.end()
      setTimeout(() => socket.destroy(), 500).unref()
    },
  }
}

/** Two ends in this process, which work as two processes' do. */
export function pair() {
  const both = [ears(), ears()]
  return both.map(({ give, shut, ...listening }, i) => ({
    ...listening,
    send: value => queueMicrotask(() => both[1 - i].give(structuredClone(value))),
    trust: () => undefined,
    close: () => queueMicrotask(() => both.forEach(end => end.shut())),
  }))
}

/** Says one line to the socket at `path`, and hears the first that comes back. */
export async function callUp(path, line) {
  const channel = channelOver(connect(path))
  channel.trust()
  channel.send(line)
  return { channel, said: await channel.first() }
}
