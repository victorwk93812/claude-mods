// The sessions that are connected to the hub, and what the page has asked of them.
import { randomBytes } from 'node:crypto'

import { number, text } from './concepts.mjs'
import { isFolder, placeOf } from './projects.mjs'
import { slug } from './text.mjs'

const MAX_BUSY = 3
const HEARD_MS = 10_000
const ANSWER_MS = 10 * 60_000
const REPORTS = ['answering', 'saved', 'failed']
export const TOO_MANY = `${MAX_BUSY} answers are being written already. Wait for one to finish.`

const isUnderWay = ask => ask?.state === 'asked' || ask?.state === 'answering'

/**
 * `onSeen` hears of a project's folder when a session joins and when it leaves,
 * `onFront` when `/concepts map` is run in one. `makeCode` resolves to a code that signs
 * a browser in, for the one session that asks.
 */
export function gather({ onSeen, onFront, makeCode }) {
  const members = new Set()
  // How the last question asked in a concept is going: by place, then by id.
  const asks = new Map()
  // Who wants to hear how that goes.
  const watchers = new Set()
  // What was asked for and is not yet done, such as a new concept: what to do with each one's outcome.
  const jobs = new Map()

  const asksAt = place => asks.get(place) ?? asks.set(place, new Map()).get(place)

  // `partial` is the reply as far as it is written. It is kept here alone.
  function setAsk(member, id, state, reason = '', partial = '') {
    const held = asksAt(member.place)
    clearTimeout(held.get(id)?.timer)
    const ask = { state, reason, partial, member }
    const giveUp = (ms, why) => {
      ask.timer = setTimeout(() => setAsk(member, id, 'failed', why), ms)
      ask.timer.unref()
    }
    if (state === 'asked') giveUp(HEARD_MS, 'The session did not take the question.')
    if (state === 'answering') giveUp(ANSWER_MS, 'Nothing was heard for 10 minutes.')
    held.set(id, ask)
    for (const one of [...watchers]) if (one.place === member.place && one.id === id) one.hear()
  }

  function hear(member, said) {
    if (said.made) {
      const { job, id, isAsking, stamp, reason } = said.made
      const wanted = jobs.get(job)
      if (wanted?.member !== member) return
      if (isAsking === true && text(id)) setAsk(member, id, 'asked')
      return wanted.settle(text(id) ? { id, stamp: number(stamp) } : { reason: text(reason).slice(0, 300) || 'It could not be done.' })
    }
    const { id, state, reason } = said
    if (!text(id) || slug(id) !== id || !REPORTS.includes(state)) return
    const held = asksAt(member.place).get(id)
    // The hub before this one may have passed the question on. What was saved shows by itself.
    if (held ? isUnderWay(held) && held.member !== member : state === 'saved') return
    setAsk(member, id, state, text(reason).slice(0, 300), state === 'answering' ? text(said.text) : '')
  }

  function leave(member) {
    if (!members.delete(member)) return
    for (const [id, ask] of asksAt(member.place)) {
      if (ask.member === member && isUnderWay(ask)) setAsk(member, id, 'failed', 'The session closed before the answer was done.')
    }
    for (const job of [...jobs.values()]) if (job.member === member) job.settle({ reason: 'The session closed before it was done.' })
    onSeen(member.folder)
  }

  /** Has a session do something that it answers with `made`. Resolves { id, stamp } or { reason }. */
  function order(member, name, wanted) {
    const job = randomBytes(9).toString('base64url')
    return new Promise(resolve => {
      const settle = outcome => {
        clearTimeout(timer)
        jobs.delete(job)
        resolve(outcome)
      }
      const timer = setTimeout(() => settle({ reason: 'The session did not take it.' }), HEARD_MS)
      jobs.set(job, { member, name, settle })
      member.channel.send({ [name]: { job, ...wanted } })
    })
  }

  /** Forgets how the last question in a concept went, as a new one of its name has none. */
  function forget(place, id) {
    clearTimeout(asks.get(place)?.get(id)?.timer)
    asks.get(place)?.delete(id)
    for (const one of [...watchers]) if (one.place === place && one.id === id) one.hear()
  }

  return {
    /** Lets a session in: `said` is what it says of itself. False when that makes no sense. */
    add(channel, { folder, run, since, front, can }) {
      if (!isFolder(folder) || !/^[\w-]{16}$/.test(text(run))) return false
      const member = { channel, folder, place: placeOf(folder), run, since: number(since), front: number(front), can: Array.isArray(can) ? can.map(text) : [] }
      // One that comes back before its old connection is seen to be closed.
      for (const one of members) if (one.run === run) leave(one)
      members.add(member)
      channel.onClose(() => leave(member))
      channel.onLine(said => {
        if (said.once === true) return makeCode().then(once => channel.send({ once }), () => undefined)
        if (!('front' in said)) return hear(member, said)
        member.front = number(said.front)
        channel.send({ heard: true })
        onFront()
      })
      onSeen(folder)
      return true
    },

    folders: () => [...members].map(one => one.folder),
    tell(line) {
      for (const one of members) one.channel.send(line)
    },
    close() {
      for (const one of [...members]) one.channel.close()
    },

    /** The session that answers for a project: the last to run `/concepts map`, else the newest. */
    at: place =>
      [...members].filter(one => one.place === place).sort((a, b) => b.front - a.front || b.since - a.since)[0],

    askAt: (place, id) => asks.get(place)?.get(id),
    /** Calls `hear` whenever that changes. Gives what ends it. */
    watch(place, id, hear) {
      const one = { place, id, hear }
      watchers.add(one)
      return () => watchers.delete(one)
    },
    isAsking: (place, id) => isUnderWay(asks.get(place)?.get(id)),
    isFull: place =>
      [...jobs.values()].filter(job => job.name === 'make' && job.member.place === place).length +
        [...asksAt(place).values()].filter(isUnderWay).length >= MAX_BUSY,

    open: (member, id) => member.channel.send({ open: id }),
    stop: (member, id) => member.channel.send({ stop: id }),
    mark: (member, id, isUnclear) => member.channel.send({ unclear: { id, isUnclear } }),
    ask(member, id, question) {
      setAsk(member, id, 'asked')
      member.channel.send({ ask: { id, question } })
    },

    /** Has a session make a concept, or find it. Resolves { id } or { reason }. */
    make: (member, wanted) => order(member, 'make', wanted),

    /** Has a session delete a concept. Resolves { id, stamp }, which undo that, or { reason }. */
    async remove(member, id) {
      const writer = asks.get(member.place)?.get(id)
      // The session that deletes it stops its own answer, and waits for that.
      if (isUnderWay(writer) && writer.member !== member && writer.member.can.includes('stop')) this.stop(writer.member, id)
      const done = await order(member, 'remove', { id })
      if (done.id) forget(member.place, id)
      return done
    },
    restore: (member, id, stamp) => order(member, 'restore', { id, stamp }),
  }
}
