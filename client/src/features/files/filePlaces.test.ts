import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addPlace, choiceToShow, dropPlace, parseSavedPlaces, placeRows, shownPlace, NO_SAVED_PLACES, type PlaceFacts, type SavedPlaces } from './filePlaces'

const facts = (over: Partial<PlaceFacts> = {}): PlaceFacts => ({ provided: [{ path: '営業部', name: '営業部' }], exists: () => true, readsPrivate: () => true, ...over })

test('the company\'s places are worked out each time: a move to another department follows; only what the member added or hid is kept', () => {
  const saved = addPlace(NO_SAVED_PLACES, { path: '総務/規程' })
  assert.deepEqual(Object.keys(saved).sort(), ['added', 'chosen', 'hidden'])
  assert.deepEqual(placeRows(saved, facts()).map(r => r.path), ['営業部', '総務/規程'])
  assert.deepEqual(placeRows(saved, facts({ provided: [{ path: '開発部', name: '開発部' }] })).map(r => r.path), ['開発部', '総務/規程'])
})

test('a hidden company place stays hidden, even after it is provided again; choosing a place that goes brings back ［すべて］', () => {
  let saved: SavedPlaces = { ...NO_SAVED_PLACES, chosen: '営業部' }
  saved = dropPlace(saved, { kind: 'company', path: '営業部' })
  assert.equal(saved.chosen, null)
  assert.deepEqual(placeRows(saved, facts()), [])
  saved = { ...addPlace(saved, { path: '総務' }), chosen: '総務' }
  assert.equal(dropPlace(saved, { kind: 'mine', path: '総務' }).chosen, null)
})

test('a favourite not found says so (never another place); one in a private folder no longer read shows no name', () => {
  const saved = { ...addPlace(addPlace(NO_SAVED_PLACES, { path: '旧/資料' }), { path: '役員会/議事録', private: true as const }), chosen: '役員会/議事録' }
  const rows = placeRows(saved, facts({ exists: p => p !== '旧/資料', readsPrivate: () => false }))
  assert.deepEqual(rows[1], { kind: 'mine', path: '旧/資料', name: '資料', missing: true })
  assert.deepEqual(rows[2], { kind: 'unreadable', path: '役員会/議事録' })
  assert.equal(shownPlace(saved, rows), null, 'the tree never narrows to a place the member does not read')
})

test('opening something outside the chosen place shows everything; a damaged keep is nothing kept', () => {
  assert.equal(choiceToShow('営業部', '営業部/2026-12-12'), '営業部')
  assert.equal(choiceToShow('営業部', '営業部2/x'), null)
  assert.deepEqual(parseSavedPlaces('{"added":[{"path":"../etc"},{"path":"a/b"}],"hidden":[1],"chosen":"/"}'), { added: [{ path: 'a/b' }], hidden: [], chosen: null })
  assert.deepEqual(parseSavedPlaces('not json'), NO_SAVED_PLACES)
})

// Review of #1185–#1194: places were compared as raw strings, so a Mac's NFD spelling or another A–Z case of the same
// folder (what the push checker takes as one path, `pathKey`) made a second line, kept a hidden place shown, or lost the
// chosen place.
test('one folder spelled two ways (NFD, A–Z case) is one place: hidden, chosen and added alike', () => {
  const nfd = '営業部/ガイド'.normalize('NFD')
  const provided = facts({ provided: [{ path: 'Sales', name: 'Sales' }, { path: '営業部/ガイド', name: 'ガイド' }] })
  const hidden: SavedPlaces = { added: [{ path: nfd }], hidden: ['SALES'], chosen: nfd }
  assert.deepEqual(placeRows(hidden, provided).map(r => r.path), ['営業部/ガイド'], 'hidden stays hidden; an added copy is no second line')
  assert.equal(shownPlace(hidden, placeRows(hidden, provided)), '営業部/ガイド')
  assert.equal(choiceToShow('Sales', 'sales/a/b.md'), 'Sales')
  assert.equal(addPlace(hidden, { path: '営業部/ガイド' }), hidden, 'already added')
  assert.deepEqual(dropPlace(hidden, { kind: 'company', path: '営業部/ガイド' }).chosen, null)
  assert.deepEqual(parseSavedPlaces(JSON.stringify({ added: [{ path: 'a/B' }, { path: 'a/b' }], hidden: ['x', 'X'] })), { added: [{ path: 'a/B' }], hidden: ['x'], chosen: null })
})
