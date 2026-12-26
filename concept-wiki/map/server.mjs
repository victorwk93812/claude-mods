// A session's part in the concept map, for as long as its parent runs.
//   node server.mjs <.concepts folder> <port> [--wait]
// It joins the page, or serves it while nobody else does. With --wait it leaves a
// session of version 0.3.0 the address, and is not put first in its project.
//
// Prints one JSON object to a line:
//   { address: { ..., key, machine, service } }     where the page is (address.mjs)
//   { address: null, note }                         on no page, and why
//   { open: id }                                    show a concept in the terminal
//   { ask: { id, question } }
//   { make: { job, title, quote, question, parent } }
//   { stop: id }                                    end the answer that is being written
//   { unclear: { id, isUnclear } }
//   { remove: { job, id } }                         delete a concept
//   { restore: { job, id, stamp } }                 undo that
//   { once: code }                                  signs one browser in; '' from a hub too old for it
// and reads:
//   { claim: true }                                 /concepts map was run
//   { once: true }                                  the chat is to have a sign-in link
//   { id, state, reason, text }                     how an answer is going
//   { made: { job, id, isAsking, stamp, reason } }  how making, deleting or restoring one went
import { randomBytes } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { takeSeat } from './seat.mjs'

const [folder, port, flag] = process.argv.slice(2)
const say = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const seat = takeSeat({
  wanted: Number(port),
  folder: dirname(resolve(folder)),
  // What is asked of one session goes by this, and no other takes it.
  run: randomBytes(12).toString('base64url'),
  onAddress: address => say({ address }),
  onWaiting: note => say({ address: null, note }),
  onOrder({ open, ask, make, stop, unclear, remove, restore }) {
    if (open || ask || make || stop || unclear || remove || restore) say({ open, ask, make, stop, unclear, remove, restore })
  },
  onOnce: once => say({ once }),
  onFailure(error) {
    console.error(error.message)
    process.exit(1)
  },
})

const orders = createInterface({ input: process.stdin })
orders.on('close', () => process.exit(0))
orders.on('line', line => {
  try {
    const said = JSON.parse(line)
    if (said.claim === true) seat.settle(true)
    else if (said.once === true) seat.once()
    else seat.report(said)
  } catch {
    // Not a line this server knows.
  }
})

process.on('exit', seat.close)
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(0))
process.stdout.on('error', () => process.exit(0))

seat.settle(flag !== '--wait')

const parent = process.ppid
setInterval(() => {
  if (process.ppid !== parent) process.exit(0)
}, 2000).unref()
