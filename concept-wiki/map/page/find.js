// Find: a concept here, another project, or a new concept, by keyboard alone.
let hits = [], chosen = 0

/** How well something fits what is typed: less is better, and Infinity is not at all. */
function fitOf(want, { title, others = [], about = '' }) {
  const all = [title, ...others].map(one => one.toLowerCase())
  if (all[0] === want) return 0
  if (all[0].startsWith(want)) return 1
  if (all.some(one => one.startsWith(want) || one.includes(` ${want}`))) return 2
  if (all.some(one => one.includes(want))) return 3
  // The letters in their order, as `cvar` in "condition variable".
  let at = 0
  for (const letter of all[0]) if (letter === want[at]) at++
  if (at === want.length && want.length > 1) return 4
  return about.toLowerCase().includes(want) ? 5 : Infinity
}

function findAll(typed) {
  const want = typed.trim().toLowerCase()
  const concepts = [...nodes.values()].map(({ data }) => ({
    kind: 'Concept', title: data.title, others: data.aliases, about: data.summary, go: () => openChat(data.id), when: data.visited,
  }))
  const others = projects.filter(one => one.place !== place).map(one => ({
    kind: 'Project', title: one.name, others: [one.where], about: '', note: one.where, go: () => { location.hash = one.place }, when: one.seen,
  }))
  const ranked = list => list
    .map(one => ({ ...one, fit: want ? fitOf(want, one) : 0 }))
    .filter(one => one.fit < Infinity)
    .sort((a, b) => a.fit - b.fit || b.when - a.when)
  const found = [...ranked(concepts).slice(0, want ? 30 : 7), ...ranked(others).slice(0, want ? 8 : 5)]
  const title = typed.replace(/\s+/g, ' ').trim()
  if (place && run && !(slug(title) && idOf(title))) {
    found.push({ kind: 'New', title: title ? `New concept "${title}"` : 'New concept…', about: '', go: () => openNew(title) })
  }
  return found
}

function drawHits() {
  hits = findAll($('find').value)
  chosen = 0
  $('hits').replaceChildren(...hits.map((one, i) => {
    const el = element('li')
    el.id = `hit-${i}`
    el.setAttribute('role', 'option')
    const text = element('span', 'title', one.title)
    el.append(text)
    if (one.note || one.about) el.append(element('span', 'about', one.note || one.about))
    if (one.kind === 'Project') el.append(element('span', 'kind', 'Project'))
    el.addEventListener('pointermove', () => { if (chosen !== i) choose(i, false) })
    el.addEventListener('click', () => take(i))
    return el
  }))
  if (!hits.length) $('hits').replaceChildren(element('li', 'none', 'Nothing by that name.'))
  choose(0)
}
function choose(i, isScrolling = true) {
  chosen = i
  hits.forEach((_, at) => $(`hit-${at}`).setAttribute('aria-selected', at === i))
  $('find').setAttribute('aria-activedescendant', hits.length ? `hit-${i}` : '')
  if (isScrolling) $(`hit-${i}`)?.scrollIntoView({ block: 'nearest' })
}
function take(i) {
  $('finder').close()
  hits[i]?.go()
}

function openFind() {
  if ($('finder').open || $('new').open || $('sure').open || !$('gate').hidden) return
  $('find').value = ''
  $('find').placeholder = place ? `Find in ${$('project').textContent}, or a project` : 'Find a project'
  drawHits()
  $('finder').showModal()
  // The others may have changed since the list was last looked at.
  if (place) call('/projects').then(async ({ reply }) => {
    const found = reply && (await reply.json().catch(() => null))?.projects
    if (!found) return
    projects = found
    if ($('finder').open && !chosen) drawHits()
  })
}

$('seek').addEventListener('click', openFind)
$('find').addEventListener('input', drawHits)
$('find').addEventListener('keydown', e => {
  if (e.isComposing) return
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key]
  if (by && hits.length) choose((chosen + by + hits.length) % hits.length)
  else if (e.key === 'Enter') take(chosen)
  else return
  e.preventDefault()
})
// A press beside it closes it, as Esc does.
for (const id of ['finder', 'new', 'sure']) $(id).addEventListener('pointerdown', e => { if (e.target === $(id)) $(id).close() })

function openNew(title = '') {
  $('new').showModal()
  if (title) $('makeTitle').value = title
  $(title ? 'makeQuestion' : 'makeTitle').focus()
}
function closeNew() {
  $('new').close()
  for (const id of ['makeTitle', 'makeQuote', 'makeQuestion']) $(id).value = ''
  $('newState').textContent = ''
}
for (const id of ['add', 'first']) $(id).addEventListener('click', () => openNew())
$('cancel').addEventListener('click', closeNew)
$('make').addEventListener('submit', e => {
  e.preventDefault()
  const [title, quote, question] = ['makeTitle', 'makeQuote', 'makeQuestion'].map(id => $(id).value.trim())
  const id = idOf(title)
  if (id && !question) {
    closeNew()
    openChat(id)
  } else create({ title, quote, question }, text => { $('newState').textContent = text })
})
$('makeQuestion').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isTouch() && $('makeTitle').value.trim()) {
    e.preventDefault()
    $('make').requestSubmit()
  }
})
