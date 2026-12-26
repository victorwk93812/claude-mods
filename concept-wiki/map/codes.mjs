// Codes that sign one browser in, once: for a link in the chat, which must not hold the
// key itself. They are in the hub's memory alone, and end with it.
import { randomBytes } from 'node:crypto'

import { isSame } from './key.mjs'

const LASTS_MS = 10 * 60_000
const MAX = 4

export function oneTimeCodes() {
  // The oldest first, each with the key it stands for: a new key ends it.
  let held = []
  return {
    make(key) {
      // Hex, as an app that makes a link of it may cut it short at other signs.
      const code = randomBytes(16).toString('hex')
      held = [...held, { code, key, ends: Date.now() + LASTS_MS }].slice(-MAX)
      return code
    },
    /** Whether `given` is a code for this key. After that it is one no more. */
    spend(given, key) {
      const now = Date.now()
      held = held.filter(one => one.key === key && one.ends > now)
      const found = held.filter(one => isSame(given, one.code))
      held = held.filter(one => !found.includes(one))
      return found.length > 0
    },
    clear() {
      held = []
    },
  }
}
