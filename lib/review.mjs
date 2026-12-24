// What the review page decides without a DOM: which cards a filter leaves, in
// what order, what a verdict file says, what a link to the page carries. Plain
// JavaScript, so node tests it directly.
import { sharePlace } from './saved.mjs'

export const QUESTION = 'Is the call real?'

export const VERDICTS = [
  { v: 'real', label: 'Real', key: '1', tone: 'real' },
  { v: 'unsure', label: 'Needs a look', key: '2', tone: 'unsure' },
  { v: 'artifact', label: 'Artifact', key: '3', tone: 'artifact' },
]

export const CLEAR_KEY = '0'

export const PAGE_KEYS = {
  j: 'next card',
  k: 'previous card',
  J: 'select down',
  K: 'select up',
  n: 'note',
  o: 'open in JBrowse',
  z: 'zoomed-out view',
  Z: 'zoomed-out view on every card',
  t: 'table',
  f: 'fit',
  '/': 'search',
  '?': 'keys',
  [CLEAR_KEY]: 'clear the answer',
}

const TONES = ['real', 'unsure', 'artifact', 'accent']

/** { "question": "...", "answers": [{ "label", "value"?, "key"?, "tone"?, "title"? }] } */
export function readQuestion(text) {
  const { question, answers } = JSON.parse(text)
  if (typeof question !== 'string' || !question.trim()) {
    throw new Error('needs a "question": the text each card asks')
  }
  if (!Array.isArray(answers) || !answers.length) {
    throw new Error('needs "answers": a list of { "label" } entries')
  }
  const choices = answers.map((a, i) => {
    const label = `${a.label ?? ''}`.trim()
    const v = `${a.value ?? label}`.trim()
    const key = `${a.key ?? (i < 9 ? i + 1 : '')}`
    if (!label) {
      throw new Error(`answer ${i + 1} has no "label"`)
    }
    if (v === 'unreviewed') {
      throw new Error('"unreviewed" is what the TSV writes for no answer')
    }
    if (key.length !== 1) {
      throw new Error(`"${label}" needs a "key" of one character`)
    }
    if (Object.hasOwn(PAGE_KEYS, key)) {
      throw new Error(
        `"${label}" is keyed ${key}, which the page binds to ${PAGE_KEYS[key]}`,
      )
    }
    if (a.tone !== undefined && !TONES.includes(a.tone)) {
      throw new Error(
        `"${label}" has tone "${a.tone}": give one of ${TONES.join(', ')}`,
      )
    }
    return { v, label, key, tone: a.tone, title: a.title }
  })
  for (const field of ['v', 'key']) {
    const seen = choices.map(c => c[field])
    const twice = seen.find((x, i) => seen.indexOf(x) !== i)
    if (twice !== undefined) {
      throw new Error(
        `two answers share the ${field === 'v' ? 'value' : 'key'} "${twice}"`,
      )
    }
  }
  return { question: question.trim(), choices }
}

const EXPORT_COLUMNS = [
  'id',
  'line',
  'vcf_id',
  'chrom',
  'pos',
  'alleles',
  'locs',
  'svtype',
  'size',
  'filter',
  'event',
  'genes',
  'impact',
  'change',
  'supporting_reads',
  'support',
  'verdict',
  'note',
]

const TRIO_EXPORT_COLUMNS = ['trio_class', 'genotypes']

export function storageKey(portalId) {
  return `variant-review:${portalId}`
}

export function sizeLabel(bp) {
  if (bp === undefined) {
    return ''
  }
  return bp >= 1e6
    ? `${(bp / 1e6).toFixed(1)} Mb`
    : bp >= 1e3
      ? `${(bp / 1e3).toFixed(1)} kb`
      : `${bp} bp`
}

export const FILTER_DEFAULTS = {
  cls: 'all',
  event: 'all',
  support: 'all',
  impact: 'all',
  verdictFilter: 'all',
  q: '',
}

export const FACET_PREFIX = 'facet:'

export function matches(card, { verdicts, ...given }) {
  const { cls, event, support, impact, verdictFilter, q } = {
    ...FILTER_DEFAULTS,
    ...given,
  }
  for (const [key, wanted] of Object.entries(given)) {
    if (
      key.startsWith(FACET_PREFIX) &&
      wanted !== 'all' &&
      card.facets?.[key.slice(FACET_PREFIX.length)] !== wanted
    ) {
      return false
    }
  }
  if (cls !== 'all' && card.cls !== cls) {
    return false
  }
  if (support !== 'all' && card.support !== support) {
    return false
  }
  if (impact !== 'all' && card.impact !== impact) {
    return false
  }
  if (event !== 'all' && card.event !== event) {
    return false
  }
  const v = verdicts[card.id] ?? ''
  if (verdictFilter === 'unreviewed' && v) {
    return false
  }
  if (
    verdictFilter !== 'all' &&
    verdictFilter !== 'unreviewed' &&
    v !== verdictFilter
  ) {
    return false
  }
  if (q) {
    const hay = [
      card.title,
      card.vcfId,
      card.event,
      ...card.locs,
      ...(card.genes ?? []),
      ...(card.effects ?? []),
      card.change,
      card.alleles,
      card.filter,
      ...Object.values(card.facets ?? {}),
    ]
      .join(' ')
      .toLowerCase()
    if (
      !q
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .every(word => hay.includes(word))
    ) {
      return false
    }
  }
  return true
}

const sampleField = key => card => {
  const value = card.samples?.[0]?.fields.find(([k]) => k === key)?.[1]
  return typeof value === 'number' ? value : undefined
}

const SORTS = {
  size: card => card.size,
  reads: card => card.lanes?.[0]?.reads,
  control: card => {
    const counts = (card.lanes ?? [])
      .slice(1)
      .map(l => l.reads)
      .filter(n => n !== undefined)
    return counts.length ? Math.max(...counts) : undefined
  },
  qual: card => card.qual,
}

/**
 * The orders this callset can take: every key at least one card has a number
 * for. A FORMAT number of the first sample sorts as `format:AF`.
 */
export function sortOptions(cards) {
  const formatKeys = [
    ...new Set(
      cards.flatMap(c =>
        (c.samples?.[0]?.fields ?? [])
          .filter(([, value]) => typeof value === 'number')
          .map(([key]) => key),
      ),
    ),
  ]
  return [
    ['callset', 'Callset order'],
    ...[
      ['size', 'Largest first'],
      ['reads', 'Most supporting reads first'],
      ['control', 'Most control support first'],
      ['qual', 'Highest QUAL first'],
    ].filter(([key]) => cards.some(c => SORTS[key](c) !== undefined)),
    ...formatKeys.map(key => [`format:${key}`, `Highest ${key} first`]),
  ]
}

function reader(sort) {
  return sort.startsWith('format:')
    ? sampleField(sort.slice('format:'.length))
    : SORTS[sort]
}

/** The number a card is ordered on under `sort`, where it has one. */
export function sortValue(card, sort) {
  return reader(sort)?.(card)
}

/** Descending on the key; a card with no number for it keeps its place last. */
export function sortCards(cards, sort) {
  const read = reader(sort)
  if (!read) {
    return cards
  }
  return cards
    .map((card, i) => ({ card, i, value: read(card) }))
    .toSorted(
      (a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity) || a.i - b.i,
    )
    .map(({ card }) => card)
}

const HASH_DEFAULTS = {
  ...FILTER_DEFAULTS,
  sort: 'callset',
  view: 'cards',
  card: '',
}

/**
 * The page's filters, order and cursor as a URL fragment, defaults left out, so
 * the address bar is always a link to what the reviewer is looking at.
 */
export function toHash(state) {
  const params = new URLSearchParams()
  for (const [key, fallback] of Object.entries(HASH_DEFAULTS)) {
    const value = state[key] ?? fallback
    if (value !== fallback) {
      params.set(key, value)
    }
  }
  for (const [key, value] of Object.entries(state)) {
    if (key.startsWith(FACET_PREFIX) && value !== 'all') {
      params.set(key, value)
    }
  }
  const text = params.toString()
  return text ? `#${text}` : ''
}

export function fromHash(hash) {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  return Object.fromEntries([
    ...Object.entries(HASH_DEFAULTS).map(([key, fallback]) => [
      key,
      params.get(key) ?? fallback,
    ]),
    ...[...params].filter(([key]) => key.startsWith(FACET_PREFIX)),
  ])
}

// Only the cards this build carries. A rerun with a smaller --limit keeps the
// portalId, so earlier verdicts are still in storage: counting them reads as
// "16 of 12 judged", and dropping them throws away a review a wider rerun
// could still use.
export function tallyVerdicts(cards, verdicts, choices = VERDICTS) {
  const c = Object.fromEntries(choices.map(b => [b.v, 0]))
  for (const card of cards) {
    const v = verdicts[card.id]
    if (Object.hasOwn(c, v)) {
      c[v]++
    }
  }
  return c
}

/**
 * The cards whose verdict or note differs from the last export, or from what
 * an import brought in: the work that lives only in this browser.
 */
export function unexported(cards, { verdicts, notes }, saved) {
  return cards.filter(
    ({ id }) =>
      (verdicts[id] ?? '') !== (saved.verdicts[id] ?? '') ||
      (notes[id] ?? '') !== (saved.notes[id] ?? ''),
  ).length
}

/** `changes` over `prev`, an empty value taking the entry off */
export function mergeEdits(prev, changes) {
  const next = { ...prev }
  for (const [id, value] of Object.entries(changes)) {
    if (value) {
      next[id] = value
    } else {
      delete next[id]
    }
  }
  return next
}

/**
 * `9` split reads, `17/41` reads with the ALT of those covering it, or `3+4/41`
 * for a deletion with both
 */
export function laneCount({ split, alt, depth }) {
  return [split, alt === undefined ? undefined : `${alt}/${depth}`]
    .filter(count => count !== undefined)
    .join('+')
}

// a note is one cell: a tab or a newline in it would shear the row
const cell = text => `${text ?? ''}`.replaceAll(/[\t\r\n]+/g, ' ')

const genotypesCell = trio =>
  trio.members.map(m => `${m.sample}=${m.gt}`).join(';')

export function toTsv(cards, verdicts, notes = {}) {
  const trio = cards.some(c => c.trio)
  const lines = [
    [...EXPORT_COLUMNS, ...(trio ? TRIO_EXPORT_COLUMNS : [])].join('\t'),
  ]
  for (const c of cards) {
    lines.push(
      [
        c.id,
        c.line ?? '',
        c.vcfId ?? '',
        c.chrom ?? '',
        c.pos ?? '',
        c.alleleId ?? '',
        c.locs.join(' '),
        c.svtype ?? '',
        c.size ?? '',
        c.filter ?? '',
        c.event,
        (c.genes ?? []).join(','),
        c.impact ?? '',
        c.change ?? '',
        (c.lanes ?? [])
          .filter(l => l.reads !== undefined)
          .map(l => `${l.label}=${laneCount(l)}`)
          .join(';'),
        c.support,
        verdicts[c.id] ?? 'unreviewed',
        notes[c.id] ?? '',
        ...(trio ? [c.cls, c.trio ? genotypesCell(c.trio) : ''] : []),
      ]
        .map(cell)
        .join('\t'),
    )
  }
  return `${lines.join('\n')}\n`
}

// A card's id is its VCF line, which re-annotating the callset shifts: a
// record's place, name and alleles are what carry a verdict across that. The
// lines of a split multi-allelic site differ in the alleles alone, and two
// `<DEL>` from one base in the size alone. A file from before one of these
// columns names its records by the rest.
const RECORD_KEY = {
  chrom: c => c.chrom,
  pos: c => c.pos,
  vcf_id: c => c.vcfId,
  alleles: c => c.alleleId,
  svtype: c => c.svtype,
  size: c => c.size,
}

function groupBy(list, keyOf) {
  const groups = new Map()
  for (const x of list) {
    const key = keyOf(x)
    groups.set(key, [...(groups.get(key) ?? []), x])
  }
  return groups
}

/**
 * The answers and notes in an exported TSV. It writes every card, so a row
 * with no answer or no note says only that its reviewer had none: it is no
 * instruction to clear the ones here.
 */
export function fromTsv(text, cards, choices = VERDICTS) {
  const lines = text.split(/\r?\n/).filter(l => l.trim())
  const head = (lines.shift() ?? '').split('\t')
  if (!head.includes('id') || !head.includes('verdict')) {
    return { error: 'That file has no id and verdict columns.' }
  }
  const rows = lines.map(line => {
    const f = line.split('\t')
    return column => f[head.indexOf(column)] ?? ''
  })
  const keyed = Object.keys(RECORD_KEY).filter(c => head.includes(c))
  const keyOf = read => keyed.map(column => `${read(column) ?? ''}`).join('\t')
  const isRecord = at => head.includes('pos') && at('chrom') !== ''
  const rowsAt = groupBy(rows.filter(isRecord), keyOf)
  const cardsAt = groupBy(
    cards.filter(c => c.chrom),
    c => keyOf(column => RECORD_KEY[column](c)),
  )
  const byId = new Map(cards.map(c => [c.id, c]))

  // Records the file cannot tell apart are matched in their order, where it has
  // as many of them as the callset. With one more or less, any could be missing.
  function cardOf(at) {
    if (isRecord(at)) {
      const key = keyOf(at)
      const alike = rowsAt.get(key)
      const found = cardsAt.get(key) ?? []
      return found.length === alike.length
        ? found[alike.indexOf(at)]
        : undefined
    }
    // an event is known by its name alone, which a caller numbers afresh
    const card = byId.get(at('id'))
    return card && sharePlace(at('locs').split(' '), card.locs)
      ? card
      : undefined
  }

  const allowed = new Set(choices.map(b => b.v))
  const changes = {}
  const notes = {}
  let applied = 0
  let noted = 0
  let unknown = 0
  let unoffered = 0
  for (const at of rows) {
    const verdict = at('verdict') === 'unreviewed' ? '' : at('verdict')
    const note = at('note')
    if (!verdict && !note) {
      continue
    }
    const card = cardOf(at)
    if (!card) {
      unknown++
      continue
    }
    if (allowed.has(verdict)) {
      changes[card.id] = verdict
      applied++
    } else if (verdict) {
      unoffered++
    }
    if (note) {
      notes[card.id] = note
      noted++
    }
  }
  return { changes, notes, applied, noted, unknown, unoffered }
}
