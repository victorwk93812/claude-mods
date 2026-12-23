// Publishes the local map to the tailnet for as long as this process lives.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'

const PORTS = Array.from({ length: 10 }, (_, i) => 8747 + i)
const NO_RIGHTS = 'This user may not change Tailscale. Run once: sudo tailscale set --operator=$USER'
const run = promisify(execFile)

const lastLine = text => String(text ?? '').trim().split('\n').at(-1).slice(0, 200)
const isRefusal = text => /access denied|permission denied|--operator/i.test(text)

async function ask(...args) {
  try {
    const { stdout } = await run('tailscale', args, { timeout: 8000, maxBuffer: 16 * 1024 * 1024 })
    return JSON.parse(stdout.trim() || '{}')
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error("Tailscale isn't installed.")
    if (isRefusal(error.stderr)) throw new Error(NO_RIGHTS)
    throw new Error(`Tailscale didn't answer: ${lastLine(error.stderr) || lastLine(error.message)}`)
  }
}

/** Every port a serve configuration names, in the foreground ones inside it too. */
export function usedPorts(config) {
  const used = new Set()
  const walk = value => {
    if (!value || typeof value !== 'object') return
    for (const [key, inner] of Object.entries(value)) {
      const port = /^(?:.*:)?(\d+)$/.exec(key)?.[1]
      if (port) used.add(Number(port))
      walk(inner)
    }
  }
  walk(config)
  return used
}

async function choose() {
  const status = await ask('status', '--peers=false', '--json')
  if (status.BackendState !== 'Running') throw new Error("Tailscale isn't connected. Start it with: tailscale up")
  const name = String(status.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase()
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new Error('This machine has no Tailscale DNS name. Turn on MagicDNS.')
  const used = usedPorts(await ask('serve', 'status', '--json'))
  const port = PORTS.find(one => !used.has(one))
  if (!port) throw new Error(`Tailscale already uses ports ${PORTS[0]} to ${PORTS.at(-1)}.`)
  return `${name}:${port}`
}

// The shell waits on a pipe this process holds, so however this process ends,
// even killed outright, the pipe closes and Tailscale is ended with it.
const GUARD = '"$@" & exec >/dev/null 2>&1; cat; kill $!'

/**
 * Calls `onChange({ host, note })` as things change: `host` once the map can be
 * reached there, and '' while it can't, `note` saying why in one line.
 */
export async function publish(localPort, onChange) {
  let host
  try {
    host = await choose()
  } catch (error) {
    return onChange({ host: '', note: error.message })
  }
  // In the foreground, never --bg: Tailscale drops the route when this ends.
  const serve = ['tailscale', 'serve', `--https=${host.split(':')[1]}`, `http://127.0.0.1:${localPort}`]
  const child = spawn('sh', ['-c', GUARD, 'sh', ...serve], { stdio: ['pipe', 'pipe', 'pipe'] })
  let said = ''
  let isUp = false
  const slow = setTimeout(() => onChange({ host: '', note: 'Tailscale has not answered yet.' }), 15_000)
  const hear = text => {
    if (isUp) return
    said = (said + text).slice(-8000)
    const consent = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0]
    if (said.includes(`https://${host}`)) {
      isUp = true
      clearTimeout(slow)
      onChange({ host, note: '' })
    } else if (consent) {
      clearTimeout(slow)
      onChange({ host: '', note: `Allow Tailscale Serve for your tailnet first: ${consent}` })
    }
  }
  const end = why => {
    clearTimeout(slow)
    child.stdin.end()
    onChange({ host: '', note: why })
  }
  child.stdin.on('error', () => undefined)
  child.stdout.setEncoding('utf8').on('data', hear)
  child.stderr.setEncoding('utf8').on('data', hear)
  child.on('error', error => end(`Tailscale couldn't be started: ${error.message}`))
  // The shell let go of both pipes, so they end when Tailscale itself does.
  Promise.all([once(child.stdout, 'end'), once(child.stderr, 'end')]).then(() => {
    if (!child.pid) return
    if (isUp) end('Tailscale stopped sharing the map.')
    else end(isRefusal(said) ? NO_RIGHTS : `Tailscale refused: ${lastLine(said) || 'no reason given'}`)
  }, () => undefined)
}
