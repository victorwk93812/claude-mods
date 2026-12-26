// A session's place on the page: it joins the hub, or becomes it when there is none.
//
// When a hub ends, its members see their connection close, and all of them come
// here. Taking the control socket lets one of them in (control.mjs); the others
// find that one there and join it.
import { hostname } from 'node:os'

import { farPort, overSsh } from './address.mjs'
import { callUp, pair, REPLY_MS } from './channel.mjs'
import { controlSocket, placesIn } from './control.mjs'
import { makeHub } from './hub.mjs'
import { ensureKey } from './key.mjs'
import { oneProject, projectsFile } from './projects.mjs'
import { folder as stateFolder } from './state.mjs'
import { ABLE, PROTOCOL, version } from './version.mjs'

const RETRY_MS = 2000
const YIELD_MS = 5000
const YIELD_LOOK_MS = 100
const MAX_TRIES = 20

const SILENT = "Another of your sessions has the address and doesn't answer"
const NOTES = {
  old: 'A session with an older version of this mod has the address. This one joins when that ends, or takes the address now if you choose.',
  silent: `${SILENT}. This one joins as soon as it does.`,
  alone: port => `Port ${port} is taken by something else, perhaps another of your sessions. This one gets it when it is free.`,
  refused: ({ version: other, isService }) =>
    isService
      ? `The map's service is of version ${other}, which can't work with this session's ${version}. Run the command that /concepts map service gives.`
      : `A session with version ${other} of this mod has the address, which can't work with this one's ${version}. Restart that session or this one, so that both have the newest.`,
}

/**
 * `onAddress` hears the hub's address, this `machine`'s name and, as `service`, whether
 * the hub is the service: 'off', 'on', or 'other' for one of another version.
 * `onWaiting` hears why this session is on no page, `onOrder` what the page asks of it,
 * and `onOnce` the code that `once` asks for.
 */
export function takeSeat({ wanted, folder, run, onAddress, onWaiting, onOrder, onOnce, onFailure }) {
  const places = placesIn(stateFolder, hostname())
  const control = controlSocket(places)
  const since = Date.now()
  let front = 0
  // While this process is a hub, for everybody or for itself alone.
  let hub
  let isAlone = false
  // To the hub, in this process or another.
  let link
  // Whether that hub makes codes. One of version 0.5.0 or before says nothing when it is asked.
  let isMaker = false
  let noSocket = places.why
  let refusal
  let mayTakeAt = 0
  let waiting
  let heard
  let timer
  // Answers that are being written, for a hub that is new to them.
  const going = new Map()
  let queue = Promise.resolve()
  const inTurn = work => {
    queue = queue.then(work).catch(onFailure)
    return queue
  }

  const join = () => ({ join: { protocol: PROTOCOL, version, folder, run, since, front, can: ABLE } })
  function wait(note) {
    if (note !== waiting) onWaiting(note)
    waiting = note
  }
  function next(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => inTurn(() => settle(false)), ms)
  }

  /** An address in full: a hub of version 0.4.0 can't say how it is reached, nor the lines for SSH. */
  const inFull = address =>
    address.far
      ? address
      : { ...address, ...(!address.sshNote && overSsh(places.browser, farPort(wanted))), far: 'unknown', tailscale: address.tailnet ? 'on' : 'unknown' }

  function enter(channel, { version: other, isService, can }) {
    const service = !isService ? 'off' : other === version ? 'on' : 'other'
    link = channel
    isMaker = Array.isArray(can) && can.includes('once')
    waiting = undefined
    channel.onClose(() => {
      if (link !== channel) return
      link = undefined
      inTurn(() => settle(false))
    })
    for (const [id, report] of going) {
      channel.send(report)
      if (report.state !== 'answering') going.delete(id)
    }
    channel.onLine(said => {
      if (said.yield === true) mayTakeAt = Date.now() + YIELD_MS
      else if (said.heard === true) heard(true)
      else if (typeof said.once === 'string') onOnce(said.once)
      else if (said.address) onAddress({ ...inFull(said.address), machine: hostname(), service })
      else onOrder(said)
    })
  }

  function leave() {
    const [old, own] = [link, hub]
    link = hub = undefined
    isAlone = false
    old?.close()
    own?.close()
  }

  /** Makes a hub, and this session its first member. False when it can't be had now. */
  async function host({ take, orAnother, ...more }) {
    const made = makeHub({ wanted, path: places.browser, onFailure, ...more })
    // Makes the folder too.
    await ensureKey()
    if (take && !(await control.take(made.onConnection))) return false
    leave()
    hub = made
    try {
      if (!(await hub.open(orAnother))) {
        leave()
        return false
      }
    } catch (error) {
      leave()
      throw error
    }
    const [mine, its] = pair()
    hub.greet(its)
    mine.send(join())
    enter(mine, (await mine.first()).joined)
    return true
  }

  function hostAll() {
    const letGo = () =>
      inTurn(() => {
        if (!hub || isAlone) return
        leave()
        next(0)
      })
    return host({ take: true, orAnother: true, control, projects: projectsFile(hostname()), onLost: letGo, onRelease: letGo })
  }

  async function hostSelf(orAnother, portNote) {
    if (!(await host({ orAnother, projects: oneProject(), portNote, noSocket: noSocket || "another of your sessions has it and doesn't answer" }))) return false
    isAlone = true
    return true
  }

  /** Joins the hub or becomes it: 'seated', or in a word why not. */
  async function findSeat(isAsked) {
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const path = await control.living()
      if (!path) {
        if (Date.now() < mayTakeAt) return 'yielding'
        if (await hostAll()) return 'seated'
        continue
      }
      const { channel, said } = await callUp(path, join())
      if (said?.joined) {
        leave()
        enter(channel, said.joined)
        return 'seated'
      }
      channel.close()
      if (said === null) return 'silent'
      if (said?.refused) {
        refusal = said.refused
        return 'refused'
      }
      // It may have ended just then. If it is still there, it is of version 0.3.0,
      // which lets go when it is asked to, and doesn't ask for it back by itself.
      if ((await control.living()) !== path) continue
      if (!isAsked) return 'old'
      const asked = await callUp(path, { release: true })
      asked.channel.close()
    }
    return 'silent'
  }

  /** Has the hub put this session first, and look for a route anew. False when it doesn't answer. */
  function isHeard() {
    return new Promise(resolve => {
      heard = resolve
      setTimeout(() => resolve(false), REPLY_MS)
      link.onClose(() => resolve(false))
      link.send({ front })
    })
  }

  async function settle(isAsked) {
    clearTimeout(timer)
    if (isAsked) {
      front = Date.now()
      noSocket = places.why
    }
    if (link && !isAlone) {
      if (!isAsked || (await isHeard())) return
      leave()
    }
    let outcome = 'alone'
    if (!noSocket) {
      try {
        outcome = await findSeat(isAsked)
      } catch (error) {
        control.close()
        noSocket = `it can't be made in ${places.folder} (${error.code ?? error.message})`
      }
    }
    if (outcome === 'seated') return
    next(outcome === 'yielding' ? YIELD_LOOK_MS : RETRY_MS)
    if (outcome === 'yielding') return
    if (isAlone) return isAsked && (await isHeard())
    // Without sockets, whoever has the port is the hub.
    if (outcome === 'alone' && (await hostSelf(isAsked, ''))) return
    if (outcome === 'silent' && isAsked && (await hostSelf(true, SILENT))) return
    wait(outcome === 'alone' ? NOTES.alone(wanted) : outcome === 'refused' ? NOTES.refused(refusal) : NOTES[outcome])
  }

  return {
    /** With `isAsked` it is put first in its project, and a session of version 0.3.0 has to make way. */
    settle: isAsked => inTurn(() => settle(isAsked)),

    /** Asks the hub for a code that signs one browser in. One that makes none counts as saying ''. */
    once: () =>
      inTurn(() => {
        if (isMaker) link?.send({ once: true })
        else if (link) onOnce('')
      }),

    /** Tells the hub how an answer or a new concept goes. */
    report(said) {
      if (said.id !== undefined) {
        if (said.state === 'answering' || (said.state === 'failed' && !link)) going.set(said.id, said)
        else going.delete(said.id)
      }
      link?.send(said)
    },

    /** At once, so that it can be the last thing a process does. */
    close() {
      hub?.close()
      control.close()
    },
  }
}
