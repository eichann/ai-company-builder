// The write cards' copy in the renderer (writeStore.ts): the picture of the site's page on a card is never kept past the
// question it stands beside.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BrowserWriteGetResult } from '../../../shared/browser-line-writes'
import { putWrite, subscribeWrite, writeEntry } from './writeStore'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const card = (): BrowserWriteGetResult => ({
  ok: true, view: {
    title: '作業', siteLabel: 'op.example.test', phase: 'running', values: [], sentences: [], card: null, readAt: null, contentHash: null, message: null, result: null,
    press: { seq: 1, does: '送る', address: '/a', verb: '申請する', items: [] }, picture: { screen: { mediaType: 'image/jpeg', base64: 'AAAA' }, missing: 0 },
  },
})

void test('a card main did not give again keeps its rows and loses its picture', async () => {
  const stop = subscribeWrite('k1', async () => card(), 'x', () => {})
  await settle()
  assert.ok(writeEntry('k1').view?.picture)
  putWrite('k1', { ok: false, message: '届きません' }, 'x')
  assert.equal(writeEntry('k1').view?.press?.seq, 1)
  assert.equal(writeEntry('k1').view?.picture, undefined)
  stop()
})

void test('an answer that comes after the last card is gone leaves no copy', async () => {
  let answer: (r: BrowserWriteGetResult) => void = () => {}
  const stop = subscribeWrite('k2', () => new Promise(resolve => { answer = resolve }), 'x', () => {})
  stop()
  answer(card())
  await settle()
  putWrite('k2', card(), 'x')
  assert.equal(writeEntry('k2').view, null)
})
