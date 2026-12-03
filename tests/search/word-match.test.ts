import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pgWordPattern, wordMatch } from '../../lib/search/word-match'
import { fuzzyFilter, fuzzyScore } from '../../lib/fuzzy'

test('whole word: digits next to letters or dashes are word edges, digits next to digits are not', () => {
  assert.equal(wordMatch('ss-204', '204'), 'word')
  assert.equal(wordMatch('ss204', '204'), 'word')
  assert.equal(wordMatch('ss204l', '204'), 'word')
  assert.equal(wordMatch('204 black', '204'), 'word')
  assert.equal(wordMatch('2040', '204'), 'start')
  assert.equal(wordMatch('ss-2040', '204'), 'wordStart')
  assert.equal(wordMatch('ss0204', '204'), 'inside')
  assert.equal(wordMatch('ss-2040 / ss-204', '204'), 'word')
  assert.equal(wordMatch('ss-101', '204'), null)
  assert.equal(wordMatch('ram traders', 'ram'), 'word')
  assert.equal(wordMatch('ramesh', 'ram'), 'start')
})

test('searching 204 lists the 204 articles before 2040, 2042 …', () => {
  const names = ['SFG-2040', 'SL-2042', 'SFG-204', 'SS-20400', 'SS-204', 'SS-1204', 'SS-0204']
  assert.deepEqual(fuzzyFilter(names, '204', (n) => [n]), ['SFG-204', 'SS-204', 'SFG-2040', 'SL-2042', 'SS-20400', 'SS-1204', 'SS-0204'])
  assert.ok(fuzzyScore('204', '204') < fuzzyScore('SS-204', '204'))
})

test('retailer search: whole word before starts-with', () => {
  assert.deepEqual(fuzzyFilter(['Ramesh Footwear', 'Shree Ram Traders'], 'ram', (n) => [n]), ['Shree Ram Traders', 'Ramesh Footwear'])
})

test('typed words: a whole token beats a token prefix', () => {
  assert.ok(fuzzyScore('SS-204', 'ss 204') < fuzzyScore('SS-2040', 'ss 204'))
})

test('Postgres whole-word pattern escapes regex characters', () => {
  assert.equal(pgWordPattern('204'), '(^|[^0-9])204($|[^0-9])')
  assert.equal(pgWordPattern('ram'), '(^|[^[:alpha:]])ram($|[^[:alpha:]])')
  assert.equal(pgWordPattern('w/1.2'), '(^|[^[:alpha:]])w/1\\.2($|[^0-9])')
  assert.equal(pgWordPattern('  '), 'a^')
})
