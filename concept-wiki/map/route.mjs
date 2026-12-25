// Finds the Tailscale route the person set up to the map. It only ever reads.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const FIRST_PORT = 8747

// A `tailscale serve` left running in a terminal has a configuration of its own.
const partsOf = config => [config, ...Object.values(config?.Foreground ?? {})]

/** What hands `/` to this port, as { host, url, at, isPublic }. */
function leadingTo(config, port) {
  const target = new RegExp(`^http://(127\\.0\\.0\\.1|localhost):${port}/?$`)
  const parts = partsOf(config)
  const found = new Map()
  for (const part of parts) {
    for (const [name, web] of Object.entries(part?.Web ?? {})) {
      const [, host, at] = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+):(\d+)$/.exec(name.toLowerCase()) ?? []
      if (!host || !target.test(web?.Handlers?.['/']?.Proxy)) continue
      const scheme = part.TCP?.[at]?.HTTP ? 'http' : 'https'
      // Browsers leave a scheme's own port out of Host.
      const shown = at === (scheme === 'http' ? '80' : '443') ? host : `${host}:${at}`
      const isPublic = parts.some(one => one?.AllowFunnel?.[name])
      found.set(shown, { host: shown, url: `${scheme}://${shown}/`, at: Number(at), isPublic })
    }
  }
  return [...found.values()]
}

/** The addresses at which a serve configuration hands `/` to this port, but for those open to the internet. */
export const routesTo = (config, port) => leadingTo(config, port).filter(one => !one.isPublic)

/**
 * The port to make a route at: that of one open to the internet, which `serve` closes
 * again, or else one that leads nowhere yet.
 */
export function portFor(config, port) {
  const open = leadingTo(config, port).find(one => one.isPublic)
  if (open) return open.at
  const taken = new Set(partsOf(config).flatMap(part => [...Object.keys(part?.TCP ?? {}), ...Object.keys(part?.Web ?? {}).map(name => name.split(':').at(-1))]))
  let at = FIRST_PORT
  while (taken.has(String(at))) at++
  return at
}

/** What Tailscale says; undefined when it says nothing, or isn't there. */
const ask = (...words) =>
  run('tailscale', [...words, '--json'], { timeout: 2000 }).then(({ stdout }) => JSON.parse(stdout)).catch(() => undefined)

/**
 * How the tailnet gets to this port, as { state, routes, at }: 'on' by one of `routes`,
 * 'public' when the only ones are open to the internet, 'none' when one can be made, at
 * `at`, and 'off' when this machine is in no tailnet now.
 */
export async function findRoutes(port) {
  const [config, status] = await Promise.all([ask('serve', 'status'), ask('status', '--peers=false')])
  const isOff = config === undefined || /^(Stopped|NoState|Needs)/.test(status?.BackendState ?? '')
  const routes = routesTo(config, port)
  const state = isOff ? 'off' : routes.length ? 'on' : leadingTo(config, port).length ? 'public' : 'none'
  return { state, routes, at: portFor(config, port) }
}
