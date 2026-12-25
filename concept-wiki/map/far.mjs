// How a computer that comes in over SSH has this page. Its requests come by the
// socket, and name in Host what the browser there was given:
// - a port of that computer's own. It is kept in a file, with when it was last seen,
//   for the pane to say what is set up already.
// - or that computer's name in a tailnet, when it hands the page on to other devices
//   there. The name is kept in memory alone, as others may use this machine too.
// Nothing else of a request is kept.
import { readFile, rename } from 'node:fs/promises'

import { number } from './concepts.mjs'
import { putWhole } from './state.mjs'

// An open page asks every few seconds, but in a tab at the back only once a minute.
const LASTS_MS = 75_000
const SAVE_MS = 600_000

const isPort = text => Number(text) > 0 && Number(text) <= 65535
const portIn = host => {
  const [, port] = /^(?:127\.0\.0\.1|localhost):(\d{1,5})$/.exec(host) ?? []
  return isPort(port) ? Number(port) : 0
}

/** Whether this is a machine's full name in a tailnet, with or without a port. */
export function isTailnetName(host) {
  const [, port = '443'] = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net(?::(\d{1,5}))?$/.exec(host) ?? [undefined, '']
  return isPort(port)
}

/** Tells whether something is in use: from when it is first seen till it has not been for a while. */
function usage(lasts, onEnd) {
  let timer
  const use = { seen: 0, isNow: () => timer !== undefined }
  const wait = ms => {
    timer = setTimeout(() => {
      const left = use.seen + lasts - Date.now()
      if (left > 0) return wait(left)
      timer = undefined
      onEnd()
    }, ms)
    timer.unref()
  }
  /** True when it was not in use before. */
  use.note = () => {
    use.seen = Date.now()
    if (timer) return false
    wait(lasts)
    return true
  }
  use.end = () => {
    clearTimeout(timer)
    timer = undefined
  }
  return use
}

/** `onChange` hears when what is known has changed, and not at every request. */
export function farSide({ path, onChange, lasts = LASTS_MS }) {
  let port = 0
  let saved = 0
  const forward = usage(lasts, () => {
    save()
    onChange()
  })
  let relay = ''
  let isRelayMine = false
  const handing = usage(lasts, () => onChange())
  let isClosed = false
  let queue = Promise.resolve()

  function save() {
    saved = Date.now()
    const text = `${JSON.stringify({ port, seen: forward.seen })}\n`
    // Closed, the file is another hub's to write. One that can't be written is no reason to stop.
    queue = queue.then(() => isClosed || putWhole(text, draft => rename(draft, path))).catch(() => undefined)
  }

  return {
    /** Recalls the port that was seen before. */
    async load() {
      const held = await readFile(path, 'utf8').then(JSON.parse).catch(() => undefined)
      port = portIn(`localhost:${held?.port}`)
      forward.seen = port && number(held.seen)
    },

    /** Notes the Host of a request, and whether the key came with it. */
    see(host, isSigned) {
      if (isClosed) return
      const at = portIn(host)
      // Of two computers at once the first one stays, or every request would be news.
      if (at && (at === port || !forward.isNow())) {
        port = at
        const isNews = forward.note()
        if (isNews || forward.seen - saved > SAVE_MS) save()
        if (isNews) onChange()
      }
      if (!isTailnetName(host)) return
      // Whoever reaches that computer can send any name. One that came with the key is the
      // person's own, and gives way only to another such; one without gives way to that.
      if (host !== relay && (isSigned ? isRelayMine && handing.isNow() : isRelayMine || handing.isNow())) return
      const isNews = handing.note() || host !== relay || (isSigned && !isRelayMine)
      isRelayMine = isSigned || (isRelayMine && host === relay)
      relay = host
      if (isNews) onChange()
    },

    /** With a new key, a name that came with the old one may be anybody's. */
    forgetRelay() {
      handing.end()
      relay = ''
      isRelayMine = false
      onChange()
    },

    now: () => ({
      far: forward.isNow() ? 'now' : port ? 'before' : 'never',
      port,
      seen: forward.seen,
      relay: relay && `https://${relay.replace(/:443$/, '')}/`,
      relayUse: handing.isNow() ? 'now' : relay ? 'before' : 'never',
      isRelayMine,
    }),

    close() {
      isClosed = true
      forward.end()
      handing.end()
    },
  }
}
