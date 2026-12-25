// Talks to the hub. The key goes in a header, and is out of the address at once.
const LOST = 'Nothing answers here now. Open Claude Code in a project and run /concepts map.'
const SIGNED_OUT = 'This browser is signed out.'

// The key, kept in this browser alone. Another tab may have a newer one.
let key = ''
const storedKey = () => kept('key') || ''
function keepKey(value) {
  key = value
  keep('key', value)
}
/** Takes a key out of the address, so that it stays in no history. */
function takeKey() {
  const given = /^#key=(.*)$/.exec(location.hash)?.[1]
  if (given === undefined) return false
  history.replaceState(null, '', location.pathname)
  if (/^[\w-]{43}$/.test(given)) keepKey(given)
  return true
}

/** A request with the key. Gives { reply } when it went well, else { failed } in words. */
async function call(path, body, method = body ? 'POST' : 'GET', signal = undefined) {
  const used = key
  let reply
  try {
    reply = await fetch(path, {
      method,
      headers: { 'x-concepts-token': used, 'x-concepts-run': run },
      body: body && JSON.stringify(body),
      signal,
    })
  } catch {
    return { failed: LOST }
  }
  if (reply.ok) return { reply }
  if (reply.status === 401) {
    // Only the key that was refused is forgotten.
    if (used === key) {
      const other = storedKey()
      if (other !== used) key = other
      else keepKey('')
    }
    if (!key) lock()
    return { failed: SIGNED_OUT }
  }
  // Another session answers now, or none does.
  if (reply.status === 412 || reply.status === 409) load()
  // A proxy in front answers for itself when nothing is there.
  const { status } = reply
  return { status, failed: status === 502 || status === 504 ? LOST : await reply.text().catch(() => LOST) }
}

// The hub says something every few seconds, if only that it is there.
const QUIET_MS = 20_000

/**
 * Hears an answer as it is written, piece by piece, until it is over or the line
 * breaks. A browser has few connections to spare, so none is kept open otherwise.
 */
async function listen(path, line, hear) {
  let quiet
  const wait = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => line.abort(), QUIET_MS)
  }
  try {
    const { reply } = await call(path, undefined, 'GET', line.signal)
    const reader = reply?.body?.getReader?.()
    if (!reader) return
    const decoder = new TextDecoder()
    let rest = ''
    for (;;) {
      wait()
      const { done, value } = await reader.read()
      if (done) return
      const parts = (rest + decoder.decode(value, { stream: true })).split('\n\n')
      rest = parts.pop()
      for (const part of parts) if (part.startsWith('data: ')) hear(JSON.parse(part.slice(6)))
    }
  } catch {
    // Broken off. Asking now and then takes over.
  } finally {
    clearTimeout(quiet)
  }
}
