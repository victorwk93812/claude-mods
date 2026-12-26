// A session of version 0.3.0, as far as others meet it: it holds the control socket,
// lets go when it is asked to, waits, and takes it back once that is free.
import { hostname } from 'node:os'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'

import { callUp, channelOver } from '../channel.mjs'
import { controlSocket, placesIn } from '../control.mjs'

const YIELD_MS = 5000
const RETRY_MS = 2000
const MAX_ASKS = 20

export async function oldSession(state) {
  const folder = join(state, 'concept-wiki')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const control = controlSocket(placesIn(folder, hostname()))
  let timer
  const next = ms => {
    clearTimeout(timer)
    timer = setTimeout(take, ms)
  }
  const s = { heard: [], released: 0, asked: 0, isHolder: () => control.isHeld() }
  async function hear(socket) {
    const channel = channelOver(socket)
    const said = await channel.first()
    if (said) s.heard.push(said)
    if (said?.release !== true) return socket.destroy()
    s.released++
    control.close()
    next(YIELD_MS)
    socket.end('{"released":true}\n')
  }
  async function take() {
    if (!control.isHeld()) await control.take(hear)
    next(RETRY_MS)
  }
  /** As its /concepts map does. */
  s.claim = async () => {
    for (; s.asked < MAX_ASKS && !(await control.take(hear)); s.asked++) {
      const path = await control.living()
      if (path) (await callUp(path, { release: true })).channel.close()
    }
    return control.isHeld()
  }
  s.close = () => {
    clearTimeout(timer)
    control.close()
  }
  await take()
  return s
}

/** A hub that answers every first line with these replies, or with nothing. What comes after is in `later`. */
export async function oddHub(state, ...replies) {
  const folder = join(state, 'concept-wiki')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const control = controlSocket(placesIn(folder, hostname()))
  const s = { heard: [], later: [], close: control.close }
  await control.take(async socket => {
    const channel = channelOver(socket)
    s.heard.push(await channel.first(60_000))
    channel.onLine(line => s.later.push(line))
    for (const reply of replies) channel.send(reply)
  })
  return s
}
