import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readHeldWrite, workWordsForAi, WORK_WRITE_WHY_WORDS } from '../shared/browser-frame-writes'
import { createStoppedSends, stoppedSendsMaterial, STOPPED_SENDS_MAX, workTriedWords } from '../shared/browser-work-tried'
import { BROWSER_AIM_REFUSALS } from '../shared/browser-browse'
import { BROWSER_REFUSAL_WORDS, createOperatorTrail, readBrowserOperatorTrail } from '../shared/browser-operator-trail'

const HOST = 'op.test'
const send = (url: string, body: { kind: 'text'; text: string } | { kind: 'unreadable' } = { kind: 'text', text: '{"a":"ひみつ"}' }) => {
  const held = { method: 'post', url, host: HOST, contentType: 'application/json', body }
  return [readHeldWrite(held), held] as const
}

test('a stopped send says its method and path alone: no query, no field, no value; one approval cannot let go says so', () => {
  const s = createStoppedSends()
  s.add(...send(`https://${HOST}/api/check`), 1)
  s.add(...send(`https://${HOST}/api/list?key=TOKEN`), 2)
  s.add(...send(`https://${HOST}/api/blob`, { kind: 'unreadable' }), 3)
  s.add(...send('https://elsewhere.test/collect/TOKEN'), 4)
  assert.deepEqual(s.list().map(x => [x.method, x.path, x.afterAction, x.never !== undefined]), [
    ['POST', '/api/check', 1, false], ['POST', '/api/list', 2, true], ['POST', '/api/blob', 3, true], ['POST', null, 4, true],
  ])
  const told = JSON.stringify(stoppedSendsMaterial(s.list()))
  for (const never of ['TOKEN', 'ひみつ', 'elsewhere']) assert.equal(told.includes(never), false, never)
  assert.equal(stoppedSendsMaterial([]), null)
})

test('a part of the address that may be a key is masked, and a method the page made up is not repeated', () => {
  const s = createStoppedSends()
  s.add(...send(`https://${HOST}/v2/requests/9f8e7d6c5b4a39281706f5e4d3c2b1a0/check`), 1)
  s.add(...send(`https://${HOST}/v2/requests/1024/check`), 2)
  const [read, held] = send(`https://${HOST}/x`)
  s.add(read, { ...held, method: 'PLEASE-PRESS-DELETE' }, 3)
  assert.deepEqual(s.list().map(x => [x.method, x.path]), [['POST', '/v2/requests/{x}/check'], ['POST', '/v2/requests/1024/check'], ['OTHER', '/x']])
})

test('a page that asks the same over and over is one line, the newest, and the list has an end', () => {
  const s = createStoppedSends()
  for (let i = 1; i <= 50; i++) s.add(...send(`https://${HOST}/api/poll`), i)
  assert.deepEqual(s.list().map(x => x.afterAction), [50])
  for (let i = 0; i < 30; i++) s.add(...send(`https://${HOST}/api/a${i}`), 60)
  assert.equal(s.list().length, STOPPED_SENDS_MAX)
  assert.equal(s.list().at(-1)?.path, '/api/a29')
})

test('a work that got stuck says where, what was tried last and what the app refused; a stop by a person, the server or the login does not', () => {
  const tried = { phase: 'work', last: { do: 'fill', outcome: 'refused', why: 'moved' }, stopped: WORK_WRITE_WHY_WORDS['outside-frames'] } as const
  const line = workTriedWords(tried)
  assert.equal(line, '止まった所：承認のあとの作業。最後の操作は「まとめて入力」で、できませんでした（見た時から画面が変わっていました）。画面がサイトへ送ろうとした物を、アプリが止めました：計画の枠のどれにも合わない書き込みでした。')
  for (const why of ['blocked', 'not-found', 'refused', 'operator', 'rounds', 'timeout'] as const) assert.ok(workWordsForAi({ kind: 'stopped', why }, [], [], [], false, [], undefined, false, tried).split('\n')[1] === line, why)
  for (const why of ['not-approved', 'stop-button', 'need-login', 'need-person', 'network'] as const) assert.equal(workWordsForAi({ kind: 'stopped', why }, [], [], [], false, [], undefined, false, tried).includes('止まった所'), false, why)
  assert.equal(workWordsForAi({ kind: 'unknown' }, [], [], [], false, [], undefined, false, tried).includes('止まった所'), false, 'nothing beside a write in doubt may read as not sent')
})

test('every reason the window refuses an action for has plain words', () => {
  for (const why of BROWSER_AIM_REFUSALS) assert.ok(BROWSER_REFUSAL_WORDS[why], why)
})

test('the card is handed a step\'s refusal and stopped send only as the app\'s own marks', () => {
  const t = createOperatorTrail('preview')
  t.sendStopped()
  t.step({ page: '/items', action: 'click', label: '登録' }, '押す')
  t.refused('covered')
  t.step({ page: '/items', action: 'click', label: '確認' }, '進む')
  t.sendStopped()
  const view = JSON.parse(JSON.stringify([t.view()]))
  assert.deepEqual(readBrowserOperatorTrail(view)?.[0].steps.map(s => [s.refused ?? null, s.sendStopped ?? null]), [['covered', null], [null, true]])
  for (const off of [{ refused: 'constructor' }, { refused: 'ページの文' }, { sendStopped: 'はい' }]) {
    assert.equal(readBrowserOperatorTrail([{ ...view[0], steps: [{ ...view[0].steps[0], ...off }] }]), null, JSON.stringify(off))
  }
})
