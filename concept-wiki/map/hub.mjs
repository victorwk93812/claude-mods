// The hub: the one process that serves the page. The others are its members, and
// so is the session it runs in itself, if any.
//
// Over the control socket a member's first line is
//   { join: { protocol, version, folder, run, since, front, can } }
// where `run` names the session, `since` is when it started and `front` when it last
// ran /concepts map. `can` lists what it does besides answering, and a version that
// does nothing else leaves it out. It is answered { joined: { protocol, version, isService, can } },
// where `can` is the same of the hub, or { refused: { protocol, version, isService } }. From
// then on the hub says
//   { address: { ..., key } }                what address.mjs says of it
//   { open: id }  { ask: { id, question } }  { make: { job, title, quote, question, parent } }
//   { stop: id }  { unclear: { id, isUnclear } }   only to one that can, as the next two
//   { remove: { job, id } }  { restore: { job, id, stamp } }   deletes a concept, or undoes that
//   { heard: true }                          at once, to { front }
//   { once: code }                           to { once }: it signs one browser in (codes.mjs)
//   { yield: true }                          the service takes over: leave it time to
// and the member
//   { front: time }  { id, state, reason, text }  { made: { job, id, isAsking, reason } }
//   { made: { job, id, stamp, reason } }     of { remove } and { restore }: `stamp` is what undoes it
//   { once: true }                           only to a hub that can: others say nothing
//
// Two more first lines get one answer:
//   { release: true, service: true }  from the service: { released: true }, or
//                                     { refused } by a service that is there already
//   { who: true }                     { hub: { protocol, version, isService, local, pid } }
//
// Version 0.3.0 says { release: true } alone, and closes on any line it doesn't know.
import { openDoors } from './address.mjs'
import { channelOver } from './channel.mjs'
import { oneTimeCodes } from './codes.mjs'
import { ensureKey } from './key.mjs'
import { gather } from './members.mjs'
import { HUB_ABLE, PROTOCOL, version } from './version.mjs'
import { webHandler } from './web.mjs'

const UPKEEP_MS = 2000

/**
 * With `control` it is the hub for everybody, and holds that already when it is
 * opened. Without, it serves one session on a port, and `noSocket` says why.
 * `onLost` hears when others can't find it any more, and `onRelease` when the
 * service wants its place; a service has none.
 */
export function makeHub({ wanted, control, path, noSocket = '', portNote = '', projects, onAddress, onLost, onRelease, onFailure }) {
  const me = { protocol: PROTOCOL, version, isService: !!control && !onRelease }
  let key = ''
  let address
  let timer
  let isClosed = false

  const codes = oneTimeCodes()
  const members = gather({
    // Closed, the list is another hub's to write.
    onSeen: folder => isClosed || projects.note([folder], true).catch(() => undefined),
    onFront: () => announce(),
    // Just after a reset the key held here is still the last one.
    makeCode: async () => codes.make(await ensureKey()),
  })
  const doors = openDoors({
    wanted, path, noSocket, portNote,
    handler: webHandler({ projects, members, codes, isKnown: request => doors.knows(request) }),
    onChange: now => {
      address = now
      tell()
    },
  })

  function tell() {
    if (!address || isClosed) return
    onAddress?.({ ...address })
    members.tell({ address: { ...address, key } })
  }
  const announce = () => doors.announce().catch(onFailure)

  async function upkeep() {
    // Someone may have emptied the folder.
    if (control && !((await doors.isSocketThere()) && (await control.isInPlace()))) return onLost()
    if (await doors.openPort(false)) announce()
    const now = await ensureKey().catch(() => key)
    if (now !== key) {
      key = now
      // This says the address anew as well.
      doors.forgetRelay()
    }
    // A list that can't be written now is no reason to stop.
    await projects.note(members.folders()).catch(() => undefined)
  }
  function next() {
    timer = setTimeout(async () => {
      if (!isClosed) await upkeep().catch(error => isClosed || onFailure(error))
      if (!isClosed) next()
    }, UPKEEP_MS)
  }

  /** Lets a session in, or says why not. */
  function admit(channel, join) {
    if (join.protocol !== PROTOCOL) {
      channel.send({ refused: me })
      return channel.close()
    }
    if (!members.add(channel, join)) return channel.close()
    channel.trust()
    channel.send({ joined: { ...me, can: HUB_ABLE } })
    if (address) channel.send({ address: { ...address, key } })
  }

  const self = {
    async open(orAnother) {
      key = await ensureKey()
      if (control) await doors.openSocket()
      await doors.openPort(orAnother)
      if (!doors.isOpen()) return false
      next()
      announce()
      return true
    },

    /** Hears the first line on a channel, and does what it asks. */
    async greet(channel) {
      const said = await channel.first()
      if (isClosed || !said) return channel.close()
      if (said.join) return admit(channel, said.join)
      if (said.who === true) channel.send({ hub: { ...me, local: address?.local ?? '', pid: process.pid } })
      if (said.release === true && said.service === true) {
        if (onRelease) {
          members.tell({ yield: true })
          // What is being written to the list goes first.
          await projects.all().catch(() => undefined)
          await onRelease()
          channel.send({ released: true })
        } else channel.send({ refused: me })
      }
      channel.close()
    },
    onConnection: socket => self.greet(channelOver(socket)),

    /** At once, so that it can be the last thing a process does. */
    close() {
      isClosed = true
      clearTimeout(timer)
      codes.clear()
      doors.close()
      members.close()
      control?.close()
    },
  }
  return self
}
