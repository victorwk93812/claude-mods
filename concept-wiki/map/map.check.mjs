// Checks the map's server and its Markdown: node --test map/map.check.mjs
// Tailscale is a stand-in script here; the real one is never run.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { usedPorts } from './tailnet.mjs'
import { renderMarkdown, slug } from './text.mjs'

const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url))
const HOST = 'machine.example.ts.net'
const top = await mkdtemp(join(tmpdir(), 'concept-map-'))
after(() => rm(top, { recursive: true, force: true }))

const folder = join(top, '.concepts')
await mkdir(join(folder, 'nodes'), { recursive: true })
await writeFile(join(top, 'secret.md'), '<!-- concept-wiki:user chat now -->\n### You\n\nsecret\n')
await writeFile(join(folder, 'graph.json'), JSON.stringify({
  version: 1,
  nodes: {
    mutex: { id: 'mutex', title: 'Mutex', session: 'private-session' },
    bad: { id: '../../secret', title: 'Bad' },
    odd: null,
  },
}))
await writeFile(join(folder, 'nodes', 'mutex.md'),
  '---\nid: "mutex"\n---\n\n# Mutex\n\n<!-- concept-wiki:user chat now -->\n### You\n\nwhy?\n\n<!-- concept-wiki:assistant chat now -->\n### Claude\n\nA lock.\n')

// The stand-in notes its arguments and its process, then does as FAKE says.
const bin = join(top, 'bin')
await mkdir(bin)
await writeFile(join(bin, 'tailscale'), `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$1 $2" in
  "status "*)
    [ "$FAKE" = stopped ] && { echo '{"BackendState":"Stopped"}'; exit 0; }
    echo '{"BackendState":"Running","Self":{"DNSName":"${HOST}."}}' ;;
  "serve status")
    echo '{"TCP":{"443":{"HTTPS":true}},"Foreground":{"a1":{"TCP":{"8747":{"HTTPS":true}}}}}' ;;
  "serve --https"*)
    [ "$FAKE" = denied ] && { echo 'Access denied: serve config denied' >&2; echo >&2; echo "Use 'sudo tailscale serve'." >&2; exit 1; }
    [ "$FAKE" = consent ] && { echo 'To enable, visit:'; echo '  https://login.tailscale.com/f/serve?node=x'; exec sleep 300; }
    echo $$ > "$FAKE_LOG.pid"
    echo 'Available within your tailnet:'; echo
    echo "https://${HOST}:\${2#--https=}/"
    [ "$FAKE" = drops ] && { sleep 1; exit 0; }
    exec sleep 300 ;;
esac
`)
await chmod(join(bin, 'tailscale'), 0o755)

let count = 0
async function serve(fake, { isWrapped = false, path = `${bin}:${process.env.PATH}` } = {}) {
  const log = join(top, `log-${count++}`)
  const argv = [process.execPath, SERVER, folder, ...(fake ? ['--tailnet'] : [])]
  // Wrapped, the server's parent is a shell that can die without it.
  const child = isWrapped
    ? spawn('sh', ['-c', '"$@" <&3 & echo $! >&2; wait', 'sh', ...argv], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env: { ...process.env, PATH: path, FAKE: fake, FAKE_LOG: log } })
    : spawn(argv[0], argv.slice(1), { env: { ...process.env, PATH: path, FAKE: fake, FAKE_LOG: log } })
  const said = []
  let rest = ''
  let errors = ''
  child.stderr.on('data', text => { errors += text })
  child.stdout.on('data', text => {
    const lines = (rest + text).split('\n')
    rest = lines.pop()
    said.push(...lines.map(line => JSON.parse(line)))
  })
  const heard = async test => {
    for (let i = 0; i < 200; i++) {
      const hit = said.find(test)
      if (hit) return hit
      await sleep(50)
    }
    throw new Error(`never said; got ${JSON.stringify(said)} ${errors}`)
  }
  const { url } = await heard(one => one.url)
  const { port, searchParams } = new URL(url)
  const token = searchParams.get('t')
  // Plain http, as fetch won't set a Host.
  const call = (path, { method = 'GET', headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const sending = request({ host: '127.0.0.1', port, path, method, headers: { 'x-concepts-token': token, ...headers } }, reply => {
        let text = ''
        reply.on('data', piece => { text += piece }).on('end', () => resolve({ status: reply.statusCode, headers: reply.headers, text }))
      })
      sending.on('error', reject)
      sending.end(body)
    })
  const ask = (id, question) => call('/ask', { method: 'POST', body: JSON.stringify({ id, question }) })
  const tell = value => child.stdin.write(`${JSON.stringify(value)}\n`)
  return { child, said, heard, call, ask, tell, token, log, errors: () => errors }
}

const isAlive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function ends(pid) {
  for (let i = 0; i < 100 && isAlive(pid); i++) await sleep(50)
  assert.equal(isAlive(pid), false, `process ${pid} is still running`)
}
const pidOf = async log => Number(await readFile(`${log}.pid`, 'utf8'))

test('nothing is served without the token, to a foreign Host, or through Funnel', async () => {
  const { child, call, token } = await serve()
  assert.equal((await call(`/?t=${token}`)).status, 200)
  assert.equal((await call('/')).status, 403)
  assert.equal((await call('/?t=wrong')).status, 403)
  for (const path of ['/data', '/chat?id=mutex']) {
    assert.equal((await call(path)).status, 200)
    assert.equal((await call(path, { headers: { 'x-concepts-token': 'wrong' } })).status, 403)
    assert.equal((await call(path, { headers: { host: 'evil.example' } })).status, 403)
    assert.equal((await call(path, { headers: { host: `${HOST}:8748` } })).status, 403)
    assert.equal((await call(path, { headers: { 'tailscale-funnel-request': '?1' } })).status, 403)
  }
  assert.equal((await call('/ask', { method: 'POST', headers: { 'x-concepts-token': '' }, body: '{}' })).status, 403)
  child.kill()
})

test('the page has one nonce, a strict policy and the shared code', async () => {
  const { child, call, token } = await serve()
  const { headers, text } = await call(`/?t=${token}`)
  const nonce = /script-src 'nonce-([^']+)'/.exec(headers['content-security-policy'])[1]
  assert.match(headers['content-security-policy'], /^default-src 'none'/)
  assert.equal(text.split(`nonce="${nonce}"`).length, 3)
  assert.ok(!/__(NONCE|SHARED)__|innerHTML|^export /m.test(text))
  const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(text)[1]
  assert.doesNotThrow(() => new Function(script))
  child.kill()
})

test('only concepts in the graph with safe ids can be read, opened or asked', async () => {
  const { child, said, call, ask } = await serve()
  const data = await call('/data')
  assert.deepEqual(JSON.parse(data.text).map(one => one.id), ['mutex'])
  assert.ok(!data.text.includes('private-session'))
  assert.deepEqual(JSON.parse((await call('/chat?id=mutex')).text).turns, [
    { role: 'user', kind: 'chat', text: 'why?' },
    { role: 'assistant', kind: 'chat', text: 'A lock.' },
  ])
  for (const id of ['nothing', '', '../../secret', '../mutex', 'constructor', 'mutex%00', 'bad']) {
    assert.equal((await call(`/chat?id=${encodeURIComponent(id)}`)).status, 404, id)
    assert.equal((await call(`/open?id=${encodeURIComponent(id)}`, { method: 'POST' })).status, 404, id)
    assert.equal((await ask(id, 'hm?')).status, 404, id)
  }
  assert.equal((await ask(['mutex'], 'hm?')).status, 404)
  assert.equal((await ask('mutex', { a: 1 })).status, 400)
  assert.equal((await ask('mutex', ' ')).status, 400)
  assert.equal((await call('/ask', { method: 'POST', body: 'not json' })).status, 404)
  assert.equal((await ask('mutex', 'x'.repeat(17_000))).status, 413)
  assert.equal((await ask('mutex', 'x'.repeat(3_000_000))).status, 413)
  assert.equal(said.length, 1)
  child.kill()
})

test('a question goes out as one line, and the page hears how it went', async () => {
  const { child, call, ask, heard, tell } = await serve()
  const state = async () => {
    await sleep(100)
    const { state, reason } = JSON.parse((await call('/chat?id=mutex')).text)
    return [state, reason]
  }
  assert.equal((await ask('mutex', 'one\ntwo')).status, 202)
  assert.deepEqual((await heard(one => one.ask)).ask, { id: 'mutex', question: 'one\ntwo' })
  assert.deepEqual(await state(), ['asked', ''])
  assert.equal((await ask('mutex', 'again')).status, 409)
  child.stdin.write('not json\nnull\n')
  tell({ id: 'other', state: 'saved' })
  tell({ id: 'mutex', state: 'odd' })
  tell({ id: 'mutex', state: 'answering' })
  assert.deepEqual(await state(), ['answering', ''])
  tell({ id: 'mutex', state: 'failed', reason: 'over the limit' })
  assert.deepEqual(await state(), ['failed', 'over the limit'])
  assert.equal((await ask('mutex', 'again')).status, 202)
  tell({ id: 'mutex', state: 'saved' })
  assert.deepEqual(await state(), ['saved', ''])
  // One nobody takes up is given up on.
  assert.equal((await ask('mutex', 'anyone?')).status, 202)
  await sleep(10_200)
  assert.equal((await state())[0], 'failed')
  child.kill()
})

test('on the tailnet, one exact Host more is known, on a port not in use', async () => {
  const { child, call, heard, token, log } = await serve('ok')
  const { tailnet } = await heard(one => one.tailnet)
  assert.deepEqual(tailnet, { url: `https://${HOST}:8748/?t=${token}`, note: '' })
  const status = async (host, more) => (await call('/data', { headers: { host, ...more } })).status
  assert.equal(await status(`${HOST}:8748`), 200)
  assert.equal(await status(`${HOST}:8748`, { 'x-concepts-token': 'wrong' }), 403)
  assert.equal(await status(`${HOST}:8748`, { 'tailscale-funnel-request': '?1' }), 403)
  for (const host of [HOST, `${HOST}:8747`, `x.${HOST}:8748`, `${HOST}:8748.evil.example`]) assert.equal(await status(host), 403, host)
  const ran = (await readFile(log, 'utf8')).trim().split('\n')
  assert.equal(ran.length, 3)
  assert.match(ran[2], /^serve --https=8748 http:\/\/127\.0\.0\.1:\d+$/)
  child.kill()
  await ends(await pidOf(log))
})

test('Tailscale ends with the server, however that ends', async () => {
  for (const signal of ['SIGTERM', 'SIGKILL', 'stdin']) {
    const { child, heard, log } = await serve('ok')
    await heard(one => one.tailnet?.url)
    const pid = await pidOf(log)
    assert.equal(isAlive(pid), true)
    if (signal === 'stdin') child.stdin.end()
    else child.kill(signal)
    await ends(pid)
  }
})

test("both end when the server's parent is killed and its input stays open", async () => {
  const { child, heard, log, errors } = await serve('ok', { isWrapped: true })
  await heard(one => one.tailnet?.url)
  const server = Number(errors().trim())
  assert.equal(isAlive(server), true)
  child.kill('SIGKILL')
  await ends(server)
  await ends(await pidOf(log))
})

test('without Tailscale the local map works, and the reason is one line', async () => {
  const bare = join(top, 'bare')
  await mkdir(bare)
  for (const [fake, options, reason] of [
    ['missing', { path: bare }, /isn't installed/],
    ['stopped', {}, /isn't connected/],
    ['denied', {}, /sudo tailscale set --operator=\$USER$/],
    ['consent', {}, /https:\/\/login\.tailscale\.com\/f\/serve\?node=x$/],
  ]) {
    const { child, call, heard } = await serve(fake, options)
    const { tailnet } = await heard(one => one.tailnet)
    assert.equal(tailnet.url, '')
    assert.match(tailnet.note, reason)
    assert.ok(!tailnet.note.includes('\n'))
    assert.equal((await call('/data')).status, 200)
    child.kill()
  }
})

test('a link Tailscale drops is withdrawn', async () => {
  const { child, call, heard } = await serve('drops')
  await heard(one => one.tailnet?.url)
  assert.match((await heard(one => one.tailnet?.note)).tailnet.note, /stopped sharing/)
  assert.equal((await call('/data', { headers: { host: `${HOST}:8748` } })).status, 403)
  child.kill()
})

test('ports are found wherever a configuration names them', () => {
  const config = { TCP: { 443: {} }, Web: { 'a.example:8750': {} }, Foreground: { x: { TCP: { 8751: {} } } } }
  assert.deepEqual([...usedPorts(config)].sort(), [443, 8750, 8751])
  assert.equal(usedPorts({}).size, 0)
})

// Just enough of a document to see what was built.
const escape = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const doc = {
  createElement: tag => {
    const el = { tag, inside: [], on: {}, append: (...more) => el.inside.push(...more), addEventListener: (name, fn) => { el.on[name] = fn } }
    return el
  },
}
const html = one =>
  typeof one === 'string'
    ? escape(one)
    : `<${one.tag}${one.href ? ` href="${escape(one.href)}"` : ''}>${one.inside.map(html).join('')}</${one.tag}>`
const pressed = []
const draw = text =>
  renderMarkdown(text, doc, term => (slug(term) === 'mutex' ? () => pressed.push(term) : undefined)).map(html).join('')

test('Markdown becomes elements', () => {
  assert.equal(draw('# A *b*\n\none **two** `x < y`\nthree'), '<h3>A <em>b</em></h3><p>one <strong>two</strong> <code>x &#60; y</code>\nthree</p>')
  assert.equal(draw('- a\n  - b\n\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
  assert.equal(draw('1. a\n\n   ```js\n   x\n\n   y\n   ```\n2. b'), '<ol><li>a<pre><code>x\n\ny</code></pre></li><li>b</li></ol>')
  assert.equal(draw('```\n**a** [[Mutex]]\n'), '<pre><code>**a** [[Mutex]]\n</code></pre>')
  assert.equal(draw('> q\n\nsnake_case_name 2 * 3 * 4'), '<blockquote><p>q</p></blockquote><p>snake_case_name 2 * 3 * 4</p>')
  assert.equal(draw('see https://a.example/x.'), '<p>see <a href="https://a.example/x">https://a.example/x</a>.</p>')
  assert.equal(draw('[**a**](http://a.example)'), '<p><a href="http://a.example/"><strong>a</strong></a></p>')
})

test('only a known term is a button', () => {
  assert.equal(draw('[[Mutex|locks]] and [[Other]]'), '<p><button>locks</button> and Other</p>')
  const [p] = renderMarkdown('[[Mutex]]', doc, term => () => pressed.push(term))
  p.inside[0].on.click()
  assert.deepEqual(pressed, ['Mutex'])
})

test('hostile text stays text', () => {
  for (const text of ['<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '"><svg onload=alert(1)>']) {
    assert.equal(draw(text), `<p>${escape(text)}</p>`)
  }
  for (const address of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', '/ask']) {
    assert.ok(!draw(`[a](${address})`).includes('<a'), address)
  }
  assert.equal(draw('[<img onerror=x>](https://a.example/"onclick="x)'), '<p><a href="https://a.example/%22onclick=%22x">&#60;img onerror=x&#62;</a></p>')
})

test('text made to be slow or deep is drawn in good time', () => {
  const from = Date.now()
  for (const piece of ['*', '**a', '[', '[[', '`', '_a ', '> ', '- ', '[a](', '  - a\n', '\n> - ', 'https://a']) draw(piece.repeat(20_000))
  assert.ok(Date.now() - from < 10_000, `${Date.now() - from} ms`)
})
