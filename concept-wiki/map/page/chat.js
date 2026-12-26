// The reading panel: one concept, its chat, and the box to ask in.
const talk = $('talk'), question = $('question')

// The concept shown, its chat as the hub gave it, and what is under way.
let shown = null, chat = null, asked = 0, waiting = 0
let isSending = false, isBusy = false, isMaking = false
// The question sent last, and how often it stood in the chat by then.
let sent = null
// The turns on the page, and those that are there before they are saved: the
// question just sent, and the answer that is being written.
let drawnTurns = [], coming = []
// The open line on which an answer is heard, whether anything came over it, and how
// often one broke for this answer.
let line = null, isLineUp = false, breaks = 0

const openChat = id => { location.hash = `${place}/${encodeURIComponent(id)}` }

// The id a [[Term]] names, found as findNode in hooks/graph.ts finds it.
function idOf(term) {
  const want = slug(term)
  if (!want || nodes.has(want)) return want
  for (const { data } of nodes.values()) if ([data.title, ...data.aliases].some(one => slug(one) === want)) return data.id
  return ''
}
function pressTerm(term) {
  const isNew = !idOf(term)
  if (isNew && !(run && slug(term))) return undefined
  return {
    isNew,
    press(e) {
      const id = idOf(term)
      if (id) return openChat(id)
      // The session finds the passage in what is saved. Of an answer still being written, it is sent along.
      const el = e?.currentTarget?.closest?.('.is-live') && e.currentTarget.closest('p, li, td')
      create({ title: term, parent: shown, ...(el && { quote: el.textContent.slice(0, 1200) }) }, tell)
    },
  }
}
const copyCode = button => copyText(button.closest('.code').querySelector('code').textContent, button)
/** The text of an answer as it reads, its [[Terms]] without their brackets. */
const plain = text =>
  text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\[\[([^[\]\n|]{1,80})(?:\|([^[\]\n]{1,80}))?\]\]/g, (_, term, label) => label ?? term)))
    .join('')
function render(text) {
  try {
    return renderBlocks(text, document, pressTerm, copyCode)
  } catch {
    return [{ from: 0, el: element('p', '', text) }]
  }
}

function tell(text, isError = false, isQuiet = false) {
  setText($('state'), text)
  $('state').classList.toggle('is-error', isError === true)
  $('state').classList.toggle('is-quiet', isQuiet)
}

// Half typed questions, by concept, until the tab closes.
const draftOf = id => `draft-${place}/${id}`
function setQuestion(text) {
  question.value = text
  grow()
}
function grow() {
  if (globalThis.CSS?.supports('field-sizing', 'content')) return
  question.style.height = 'auto'
  question.style.height = `${question.scrollHeight + 2}px`
}
question.addEventListener('input', () => {
  grow()
  keep(draftOf(shown), question.value, 'tab')
})

/** Turns on what the session can do, and off what needs one. */
function setButtons() {
  const canStop = isBusy && can.includes('stop')
  question.disabled = $('add').disabled = $('first').disabled = $('terminal').disabled = $('create').disabled = !run
  $('send').disabled = !run || isBusy || isSending
  $('send').hidden = canStop
  $('stop').hidden = !canStop
  $('offline').hidden = !!run
  drawFacts()
}

function drawFacts() {
  const data = nodes.get(shown)?.data
  if (!data) return
  const canMark = !!run && can.includes('unclear')
  $('unclear').hidden = !canMark
  $('remove').hidden = !run || !can.includes('remove')
  $('unclear').setAttribute('aria-pressed', data.isUnclear)
  const facts = [!canMark && data.isUnclear && ['Still unclear', 'is-unclear'], isDue(data) && ['Due for review', 'is-due'], [factsOf(data)]].filter(Boolean)
  const now = facts.flat().join('|')
  if ($('counts').facts === now) return
  $('counts').facts = now
  $('counts').replaceChildren(...facts.map(([text, name]) => element('span', name, text)))
}

/** The heading: what the concept is, where it sits, and where it came from. */
function drawAbout(id) {
  const { data } = nodes.get(id)
  setText($('title'), data.title)
  setText($('summary'), data.summary)
  setText($('quote'), data.quote)
  $('passage').hidden = !data.quote
  setText($('open'), data.open?.length ? `Not clear yet: ${data.open.join('; ')}` : '')
  question.placeholder = `Ask about ${data.title}`
  const { childrenOf } = family()
  const above = []
  for (let at = data.parent; nodes.has(at) && at !== id && !above.includes(at); at = nodes.get(at).data.parent) above.unshift(at)
  const below = childrenOf.get(id)
  const isNear = one => one !== id && nodes.has(one) && !below.includes(one) && one !== data.parent
  const related = [...new Set([...(data.related ?? []), ...[...nodes.values()].filter(one => one.data.related?.includes(id)).map(one => one.data.id)])].filter(isNear)
  const now = JSON.stringify([place, id, [above, below, related].map(ids => ids.map(one => [one, nodes.get(one).data.title]))])
  if ($('near').drawnFrom === now) return
  $('near').drawnFrom = now
  const link = one => {
    const el = element('a', 'concept', nodes.get(one).data.title)
    el.href = `#${place}/${encodeURIComponent(one)}`
    return el
  }
  $('above').replaceChildren(...above.map(link))
  $('near').replaceChildren(...[['Leads to', below], ['Related', related]].flatMap(([name, ids]) => {
    if (!ids.length) return []
    const list = element('dd')
    list.append(...ids.map(link))
    return [element('dt', '', name), list]
  }))
}

function clearAbout() {
  for (const id of ['title', 'summary', 'quote', 'open', 'above', 'near', 'counts']) $(id).replaceChildren()
  $('near').drawnFrom = $('counts').facts = question.placeholder = ''
}

/** Puts the panel in step with the address, and its heading with the graph. */
function showChat() {
  const node = route().place === place ? nodes.get(route().id) : undefined
  const id = node?.data.id ?? null
  const before = shown
  $('chat').hidden = $('grip').hidden = !node
  document.body.classList.toggle('is-reading', !!node)
  if (id !== before) {
    closeChat()
    shown = id
    talk.scrollTop = 0
  }
  if (node) drawAbout(id)
  else clearAbout()
  setButtons()
  document.title = node ? `${node.data.title} · ${$('project').textContent}` : place && $('project').textContent ? `${$('project').textContent} · concepts` : 'Concept map'
  if (id === before) {
    if (chat) keepPlace(() => drawTurns(chat.turns))
    return
  }
  cover()
  markOpen()
  drawOutline()
  if (!id) {
    if (before && place) (isMapShown() ? nodes.get(before)?.el : $(`row-${before}`))?.focus({ preventScroll: true })
    if (isWhole) fit()
    return
  }
  setQuestion(kept(draftOf(id), 'tab'))
  if (isWhole) fit()
  else bringIn(node, true)
  $('title').focus({ preventScroll: true })
  loadChat()
}

function closeChat() {
  closeSure()
  chat = sent = null
  asked++
  clearTimeout(waiting)
  hangUp()
  breaks = 0
  isBusy = isAway = hasNews = false
  gliding = 0
  card.hidden = true
  for (const { writer } of [...drawnTurns, ...coming]) writer?.close()
  drawnTurns = []
  coming = []
  $('turns').replaceChildren()
  setQuestion('')
  tell('')
  showLatest()
}

/** Goes from a concept that was deleted to its project. The browser's Back doesn't lead to it again. */
function leaveConcept() {
  history.replaceState(null, '', `#${place}`)
  showChat()
}

/** Leaves a message standing for a while before the next look. */
function pause() {
  asked++
  clearTimeout(waiting)
  waiting = setTimeout(loadChat, 4000)
}

const timesAsked = text => (chat?.turns ?? []).filter(one => one.role === 'user' && one.text === text).length

async function loadChat() {
  clearTimeout(waiting)
  const id = shown, turn = ++asked
  if (!id) return
  const { reply, failed, status } = await call(`/chat?place=${place}&id=${encodeURIComponent(id)}&have=${chat?.version ?? ''}`)
  const got = reply && (await reply.json().catch(() => null))
  // Something newer was asked for while this was on its way.
  if (turn !== asked) return
  if (!got) {
    // Deleted elsewhere, as the next look at the graph shows.
    if (status === 404) load()
    tell(failed ?? LOST, true)
    waiting = setTimeout(loadChat, 4000)
    return
  }
  const isFirst = !chat
  chat = { ...got, turns: got.turns ?? chat?.turns ?? [] }
  isBusy = got.state === 'asked' || got.state === 'answering'
  setRun(got.run, got.can)
  keepPlace(() => {
    drawTurns(chat.turns)
    if (isBusy) showLive(got.state, isLineUp ? '' : got.partial)
    else dropComing()
  }, isFirst)
  if (isBusy) {
    tell(got.state === 'asked' ? 'Sending your question…' : 'Claude is answering…', false, true)
    follow()
  } else {
    hangUp()
    breaks = 0
    if (got.state === 'failed') {
      tell(got.reason === 'stopped' ? 'Stopped before there was an answer.' : `No answer: ${got.reason}`, true)
      // A question that never reached the chat goes back in its box.
      if (sent && timesAsked(sent.text) <= sent.times && !question.value) {
        setQuestion(sent.text)
        keep(draftOf(id), sent.text, 'tab')
      }
    } else tell('')
    sent = null
  }
  waiting = setTimeout(loadChat, isBusy && !isLineUp ? 500 : 4000)
}

function hangUp() {
  line?.abort()
  line = null
  isLineUp = false
}
/** Hears the answer over an open line while it is being written. Without one, it is asked for now and then. */
async function follow() {
  if (line || breaks > 2) return
  const mine = line = new AbortController()
  let text = ''
  await listen(`/stream?place=${place}&id=${encodeURIComponent(shown)}`, mine, ({ state, at, add }) => {
    if (line !== mine) return
    if (!isLineUp) {
      isLineUp = true
      clearTimeout(waiting)
      waiting = setTimeout(loadChat, 4000)
    }
    if (state !== 'asked' && state !== 'answering') return
    // Something went missing: better to begin again.
    if (at > text.length) return mine.abort()
    text = text.slice(0, at) + add
    if (chat && state !== chat.state) chat.state = state
    showLive(state, text)
  })
  if (line !== mine) return
  // Over, or broken off. When nothing came over it, the next look is on its way already.
  const wasUp = isLineUp
  line = null
  isLineUp = false
  breaks++
  if (wasUp) loadChat()
}

/** Changes what is read without moving the reader, unless they are at the end and follow it. */
let isAway = false, gliding = 0, lastTop = 0, isAtEnd = false
// Whether something was written below while the reader was elsewhere.
let hasNews = false
const toEnd = () => talk.scrollHeight - talk.scrollTop - talk.clientHeight
function keepPlace(change, isFirst = false) {
  const top = talk.scrollTop, height = talk.scrollHeight
  const isFollowing = !isFirst && !isAway && (gliding > 0 || toEnd() < 40)
  change()
  if (!isFollowing) {
    if (talk.scrollTop !== top) talk.scrollTop = top
    if (!isFirst && talk.scrollHeight > height) hasNews = true
  } else goToEnd()
  showLatest()
}
function goToEnd() {
  if (isStill() || toEnd() > talk.clientHeight * 3) {
    talk.scrollTop = talk.scrollHeight
    return
  }
  if (gliding || toEnd() < 1) return
  let last = 0
  const step = now => {
    if (!gliding) return
    const far = toEnd()
    if (far < 1) {
      gliding = 0
      return
    }
    const share = 1 - Math.exp(-Math.min(50, now - (last || now - 16)) / 90)
    last = now
    talk.scrollTop += Math.max(1, far * share)
    gliding = requestAnimationFrame(step)
  }
  gliding = requestAnimationFrame(step)
}
function goAway() {
  isAway = true
  gliding = 0
}
function showLatest() {
  const far = toEnd()
  isAtEnd = far < 40
  if (isAtEnd) hasNews = false
  $('latest').hidden = !shown || far < 80 || !(hasNews || isBusy)
}
talk.addEventListener('scroll', () => {
  const top = talk.scrollTop
  // Up is the reader's doing: what the page does goes down. A page grown shorter ends at its end.
  if (top < lastTop - 1 && toEnd() > 2) goAway()
  else if (top > lastTop && toEnd() < 40) isAway = false
  lastTop = top
  showLatest()
}, { passive: true })
talk.addEventListener('wheel', e => { if (e.deltaY < 0 && talk.scrollTop > 0) goAway() }, { passive: true })
$('latest').addEventListener('click', () => {
  isAway = false
  goToEnd()
  // On a phone that would bring up the keyboard.
  if (!isTouch()) question.focus({ preventScroll: true })
})
// A phone's keyboard, or a longer question, takes room from the end.
if (globalThis.ResizeObserver) {
  new ResizeObserver(() => {
    if (isAtEnd && !isAway && talk.scrollTop) talk.scrollTop = talk.scrollHeight
    showLatest()
  }).observe(talk)
}

function newTurn(role, kind) {
  const el = element('article', `turn is-${role}`)
  el.setAttribute('aria-label', role === 'user' ? 'You' : 'Claude')
  const body = element('div', 'text')
  if (kind === 'dig' && role === 'assistant') el.append(element('p', 'note', 'From the code'))
  el.append(body)
  const turn = { role, el, body, text: '', names: '' }
  if (role === 'assistant') {
    const tools = element('div', 'tools')
    tools.append(button('copy quiet', 'Copy', e => copyText(plain(turn.text), e.currentTarget)))
    el.append(tools)
  }
  return turn
}

let isDrawing = false
function drawTurns(turns) {
  isDrawing = true
  // The graph's names decide what a term's press does, so they count as a change.
  const names = JSON.stringify([!!run, [...nodes.values()].map(({ data }) => [data.title, data.aliases])])
  const dropFrom = i => { for (const old of drawnTurns.splice(i)) old.el.remove() }
  turns.forEach(({ role, kind, text }, i) => {
    if (drawnTurns[i] && drawnTurns[i].role !== role) dropFrom(i)
    let turn = drawnTurns[i]
    if (!turn) {
      // What was there before it was saved stays as it is.
      turn = coming[0]?.role === role ? coming.shift() : newTurn(role, kind)
      if (!turn.el.parentNode) $('turns').insertBefore(turn.el, coming[0]?.el ?? null)
      drawnTurns.push(turn)
    }
    if (turn.writer) {
      turn.text = text
      turn.writer.take(text, true)
      if (turn.writer) return
    } else if (turn.text === text && turn.names === names) return
    Object.assign(turn, { text, names })
    patch(turn.body, render(text).map(one => one.el))
  })
  dropFrom(turns.length)
  if (!turns.length && !coming.length) $('turns').replaceChildren(element('p', 'none', 'Nothing asked here yet.'))
  else $('turns').querySelector('.none')?.remove()
  isDrawing = false
}

/** The answer that is being written, as far as it is. Before its first word there is a sign of life. */
function showLive(state, text) {
  let turn = coming.at(-1)
  if (turn?.role !== 'assistant') {
    turn = newTurn('assistant')
    turn.el.classList.add('is-live')
    turn.sign = element('p', 'thinking')
    turn.body.after(turn.sign)
    turn.writer = writer({
      body: turn.body, render, isStill,
      now: () => performance.now(),
      frame: work => requestAnimationFrame(work),
      change: work => keepPlace(() => {
        work()
        if (turn.body.childNodes.length) turn.sign.remove()
      }),
      onDone() {
        turn.writer = undefined
        turn.sign.remove()
        turn.el.classList.remove('is-live')
        if (!isDrawing && chat) keepPlace(() => drawTurns(chat.turns))
      },
    })
    // One before it that is still being let out is over now.
    for (const { writer } of drawnTurns) writer?.finish()
    coming.push(turn)
    $('turns').querySelector('.none')?.remove()
    keepPlace(() => $('turns').append(turn.el))
  }
  setText(turn.sign, state === 'asked' ? 'Sending…' : 'Thinking…')
  if (text) {
    turn.text = text
    turn.writer.take(text)
  }
}
function dropComing() {
  for (const { el, writer } of coming.splice(0)) {
    writer?.close()
    el.remove()
  }
}

async function send() {
  const id = shown, text = question.value.trim()
  if (!id || !text || !run || isBusy || isSending) return
  isSending = true
  asked++
  clearTimeout(waiting)
  setButtons()
  tell('Sending your question…', false, true)
  const from = place
  const { failed } = await call(`/ask?place=${from}`, { id, question: text })
  isSending = false
  setButtons()
  // Another project may have a concept of the same name.
  if (shown !== id || place !== from) return
  if (failed) {
    tell(failed, true)
    pause()
    return
  }
  sent = { text, times: timesAsked(text) }
  setQuestion('')
  keep(draftOf(id), '', 'tab')
  breaks = 0
  isAway = false
  // There at once: it takes the session a moment to save it.
  const turn = newTurn('user')
  turn.text = text
  patch(turn.body, render(text).map(one => one.el))
  $('turns').querySelector('.none')?.remove()
  $('turns').append(turn.el)
  coming.push(turn)
  showLive('asked', '')
  goToEnd()
  loadChat()
}

/** Has the session make a concept, or find the one so named, and goes there. */
async function create(fields, report) {
  if (isMaking || !run) return
  isMaking = true
  const from = place
  report(`Making "${fields.title}"…`)
  const { reply, failed } = await call(`/new?place=${from}`, fields)
  const id = reply && (await reply.json().catch(() => ({}))).id
  isMaking = false
  // The page has moved on to another project, and this belongs to the last one.
  if (place !== from) return
  if (!id) {
    report(failed ?? LOST, true)
    if (shown) pause()
    return
  }
  closeNew()
  await load()
  if (place !== from) return
  if (id === shown) loadChat()
  else openChat(id)
}

$('back').addEventListener('click', () => { location.hash = place })
$('terminal').addEventListener('click', async () => {
  const id = shown, from = place, { title } = nodes.get(id).data
  const { failed } = await call(`/open?place=${from}&id=${encodeURIComponent(id)}`, undefined, 'POST')
  if (shown !== id || place !== from) return
  pause()
  tell(failed ?? `Opened "${title}" in your terminal.`, !!failed)
})
$('stop').addEventListener('click', async () => {
  const id = shown
  $('stop').disabled = true
  const { failed } = await call(`/stop?place=${place}&id=${encodeURIComponent(id)}`, undefined, 'POST')
  // The answer ends by itself, and one that doesn't can be stopped again.
  setTimeout(() => { $('stop').disabled = false }, 800)
  if (failed && shown === id) tell(failed, true)
})
$('unclear').addEventListener('click', async () => {
  const { data } = nodes.get(shown), id = shown, from = place
  const isUnclear = !data.isUnclear
  $('unclear').setAttribute('aria-pressed', isUnclear)
  const { failed } = await call(`/unclear?place=${from}&id=${encodeURIComponent(id)}`, { isUnclear })
  if (shown !== id || place !== from) return
  if (failed) {
    tell(failed, true)
    return drawFacts()
  }
  // As good as done: the session writes it down, and the next look finds it.
  data.isUnclear = isUnclear
  setTimeout(load, 400)
})
$('ask').addEventListener('submit', e => {
  e.preventDefault()
  send()
})
question.addEventListener('keydown', e => {
  // Where the keyboard is on the screen, its Enter makes a new line.
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || isTouch()) return
  e.preventDefault()
  send()
})

// How wide the panel is, and whether it takes all of the page.
const PANEL = { least: 340, ground: 280 }
function setPanel(width) {
  const most = Math.max(PANEL.least, innerWidth - PANEL.ground)
  const px = Math.round(Math.max(PANEL.least, Math.min(most, width)))
  document.body.style.setProperty('--panel', `${px}px`)
  $('grip').setAttribute('aria-valuenow', Math.round(px / innerWidth * 100))
  keep('panel', String(px))
}
/** What lies under the panel can't be reached. */
function cover() {
  const isCovered = !!shown && (isNarrow() || document.body.classList.contains('is-wide'))
  for (const id of ['ground', 'outline', 'top']) $(id).inert = isCovered
}
function setWide(isWide) {
  document.body.classList.toggle('is-wide', isWide)
  $('wide').setAttribute('aria-pressed', isWide)
  keep('wide', isWide ? 'yes' : '')
  cover()
}
$('wide').addEventListener('click', () => setWide(!document.body.classList.contains('is-wide')))
$('grip').addEventListener('pointerdown', e => {
  e.preventDefault()
  $('grip').setPointerCapture(e.pointerId)
  document.body.classList.add('is-sizing')
})
$('grip').addEventListener('pointermove', e => {
  if ($('grip').hasPointerCapture(e.pointerId)) setPanel(innerWidth - e.clientX)
})
$('grip').addEventListener('lostpointercapture', () => {
  document.body.classList.remove('is-sizing')
  if (isWhole) fit()
  else bringIn(nodes.get(shown))
})
$('grip').addEventListener('dblclick', () => {
  document.body.style.removeProperty('--panel')
  keep('panel', '')
})
$('grip').addEventListener('keydown', e => {
  const by = { ArrowLeft: 32, ArrowRight: -32 }[e.key]
  if (by) setPanel($('chat').clientWidth + by)
})
if (+kept('panel')) setPanel(+kept('panel'))
setWide(kept('wide') === 'yes')
