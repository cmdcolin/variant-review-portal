import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  countReplaced,
  latest,
  mergeSaved,
  offeredOnly,
  parseSaved,
  sameSaved,
  sharePlace,
  stampChanges,
} from '../lib/saved.mjs'

test('a save writes what this tab changed over what another tab saved', () => {
  const base = { verdicts: { a: 'real', b: 'real' }, fit: true }
  const mine = { verdicts: { b: 'artifact', c: 'real' }, fit: true }
  const theirs = { verdicts: { a: 'real', b: 'real', d: 'unsure' }, fit: false }
  assert.deepEqual(mergeSaved(base, mine, theirs), {
    // `a` cleared, `b` changed and `c` added here, `d` added there
    verdicts: { b: 'artifact', c: 'real', d: 'unsure' },
    fit: false,
  })
})

test('every changed entry gets a time, a cleared one too', () => {
  const was = { verdicts: { a: 'real', b: 'real', c: 'real' } }
  const now = { verdicts: { a: 'real', b: 'artifact' } }
  const at = { verdicts: { a: 5, c: 90 } }
  assert.deepEqual(stampChanges(was, now, at, 50), {
    // `c` was answered by a clock ahead of this one
    verdicts: { a: 5, b: 50, c: 91 },
  })
})

test('of two copies each entry is the one given last, in either order', () => {
  const mine = {
    answers: { verdicts: { a: 'real', c: 'real', old: 'real' } },
    at: { verdicts: { a: 3, b: 9, c: 1 } },
  }
  const theirs = {
    answers: { verdicts: { a: 'unsure', b: 'real', d: 'artifact' } },
    at: { verdicts: { a: 7, b: 2, d: 4 } },
  }
  const both = {
    // `b` cleared here after it was answered there, `old` from before the times
    answers: {
      verdicts: { a: 'unsure', c: 'real', d: 'artifact', old: 'real' },
    },
    at: { verdicts: { a: 7, b: 9, c: 1, d: 4 } },
  }
  assert.deepEqual(latest(mine, theirs), both)
  assert.deepEqual(latest(theirs, mine), both)
  assert.deepEqual(latest(both, mine), both)
})

test('a copy saved without an answer does not take it back', () => {
  const held = {
    answers: { verdicts: { 1: 'real' } },
    at: { verdicts: { 1: 8 } },
  }
  const unaware = {
    answers: { verdicts: { 2: 'real' } },
    at: { verdicts: { 2: 9 } },
  }
  assert.deepEqual(latest(held, unaware).answers, {
    verdicts: { 1: 'real', 2: 'real' },
  })
  assert.deepEqual(latest(held, { answers: {}, at: {} }), held)
})

test('text that is no saved state reads as none', () => {
  assert.deepEqual(
    [null, '{"verdicts":', 'null', '[]', '{"a":1}'].map(parseSaved),
    [undefined, undefined, undefined, undefined, { a: 1 }],
  )
})

test('same is by content, whatever the order', () => {
  assert.ok(sameSaved({ a: 1, b: { c: 2 } }, { b: { c: 2 }, a: 1 }))
  assert.ok(!sameSaved({ a: 1 }, { b: 1 }))
  assert.ok(!sameSaved({ a: {} }, { a: undefined }))
})

test('places are shared by overlap, and a list naming none shares any', () => {
  assert.ok(sharePlace(['chr1:1,000-2,000'], ['chr2:5-9', 'CHR1:2000-3000']))
  assert.ok(!sharePlace(['chr1:1000-2000'], ['chr1:2001-3000']))
  assert.ok(!sharePlace(['chr1:1-9'], ['chr2:1-9']))
  assert.ok(sharePlace([''], ['chr2:1-9']))
})

test('an answer no button offers is left out', () => {
  assert.deepEqual(offeredOnly({ a: 'x', b: 'y' }, [{ v: 'x' }]), { a: 'x' })
  assert.deepEqual(offeredOnly(undefined, [{ v: 'x' }]), {})
})

test('an import counts a card once, however much of it differs', () => {
  assert.equal(
    countReplaced([
      [
        { 1: 'real', 2: 'real' },
        { 1: 'artifact', 2: 'real', 3: 'real' },
      ],
      [{ 1: 'mine' }, { 1: 'theirs' }],
    ]),
    1,
  )
})
