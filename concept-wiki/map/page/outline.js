// The outline: the same concepts as an indented tree, in words.
let folded = new Set(), outlinedFrom = ''

/** Each concept's children, and those that come first. */
function family() {
  const childrenOf = new Map([...nodes.keys()].map(id => [id, []]))
  const first = []
  for (const [id, { data }] of nodes) {
    if (nodes.has(data.parent) && data.parent !== id) childrenOf.get(data.parent).push(id)
    else first.push(id)
  }
  first.sort((a, b) => nodes.get(b).data.visited - nodes.get(a).data.visited)
  return { childrenOf, first }
}

function clearOutline() {
  outlinedFrom = ''
  $('outline').replaceChildren()
}

function drawOutline() {
  if (isMapShown() || !place) return
  const now = JSON.stringify([place, shown, [...folded], [...nodes.values()].map(({ data }) => data)])
  if (now === outlinedFrom) return
  outlinedFrom = now
  const { childrenOf, first } = family()
  const seen = new Set()
  const listOf = ids => {
    const list = element('ul')
    list.append(...ids.filter(id => !seen.has(id)).map(itemOf))
    return list
  }
  /** Counts what is folded away, and has it as seen. */
  const under = ids => ids.reduce((sum, id) => {
    if (seen.has(id)) return sum
    seen.add(id)
    return sum + 1 + under(childrenOf.get(id))
  }, 0)
  const itemOf = id => {
    seen.add(id)
    const { data } = nodes.get(id)
    const item = element('li')
    const row = element('div', `row${id === shown ? ' is-open' : ''}`)
    const children = childrenOf.get(id).filter(one => !seen.has(one))
    const isFolded = folded.has(id)
    if (children.length) {
      const fold = button('fold', '', () => toggleFold(id))
      fold.id = `fold-${id}`
      fold.append(sign('fold'))
      fold.setAttribute('aria-expanded', !isFolded)
      fold.setAttribute('aria-label', `What is under ${data.title}`)
      row.append(fold)
    }
    const open = button('name', '', () => openChat(id))
    open.id = `row-${id}`
    if (id === shown) open.setAttribute('aria-current', 'true')
    const title = element('span', 'title', data.title)
    if (isUnclear(data)) title.append(element('span', 'mark is-unclear', 'unclear'))
    if (isDue(data)) title.append(element('span', 'mark is-due', 'due'))
    if (isFolded && children.length) title.append(element('span', 'mark', `${under(children)} under it`))
    open.append(title)
    if (data.summary) open.append(element('span', 'about', data.summary))
    row.append(open)
    item.append(row)
    if (children.length && !isFolded) item.append(listOf(children))
    return item
  }
  const tree = listOf(first)
  // What is left sits in a loop of parents: shown rather than lost.
  for (const id of nodes.keys()) if (!seen.has(id)) tree.append(itemOf(id))
  const held = document.activeElement?.id
  $('outline').replaceChildren(tree)
  if (/^(row|fold)-/.test(held)) $(held)?.focus({ preventScroll: true })
}

function toggleFold(id) {
  folded.has(id) ? folded.delete(id) : folded.add(id)
  keep(`folded-${place}`, folded.size ? JSON.stringify([...folded]) : '')
  drawOutline()
}
function loadFolds() {
  const held = keptObject(`folded-${place}`)
  folded = new Set(Array.isArray(held) ? held : [])
}

$('outline').addEventListener('keydown', e => {
  const [, kind, id] = /^(row|fold)-(.*)$/.exec(e.target.id ?? '') ?? []
  if (!kind || !/^(Arrow(Up|Down|Left|Right)|Home|End)$/.test(e.key)) return
  e.preventDefault()
  const rows = [...$('outline').querySelectorAll('.name')]
  const at = rows.findIndex(row => row.id === `row-${id}`)
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const isFolding = e.key === 'ArrowLeft'
    if ($(`fold-${id}`) && folded.has(id) !== isFolding) toggleFold(id)
    else (isFolding ? $(`row-${nodes.get(id)?.data.parent}`) : rows[at + 1])?.focus()
    return
  }
  const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: rows.length - 1 }[e.key]
  rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus()
})
