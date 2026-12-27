// 任せた催促 as main hands them to the screens (client/shared/reminder-views.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readReminderCard, readReminderOffer, reminderOutcome, reminderRowText, reminderTimes, type ReminderOffer, type ReminderRow } from '../shared/reminder-views'

const OFFER: ReminderOffer = {
  hash: 'h1', via: '連絡ツール', waitHours: 24, on: true, watchesSource: true, stepNamesOnly: false, skipped: [{ name: '法務', why: 'only_look' }], members: [{ id: 'u1', name: '柏木' }], warnings: [],
  steps: [{ name: '1次承認', people: [{ name: '柏木', seenAs: '柏木 透' }] }, { name: '2次承認', people: [{ name: '森下', seenAs: '森下 葵' }] }],
  times: [{ from: '2026-12-16T09:00', until: '2026-12-16T11:00' }],
  texts: ['{相手}さん、ご確認をお願いします。'],
  letters: [{ step: 0, name: '柏木', texts: ['柏木さん、ご確認をお願いします。'] }, { step: 1, name: '森下', texts: ['森下さん、ご確認をお願いします。'] }],
}

test('an offer is read whole, and nothing beyond its shape comes with it', () => {
  assert.deepEqual(readReminderOffer({ ...OFFER, address: 'U123' }), OFFER)
  assert.deepEqual(readReminderCard({ is: 'offer', offer: OFFER }), { is: 'offer', offer: OFFER })
  const unseen = { ...OFFER, on: false, notSeen: '確かめられませんでした。' }
  assert.deepEqual(readReminderOffer(unseen), unseen)
})

test('an offer that does not show everyone each text they would get is no offer: nobody gets what was not shown', () => {
  assert.equal(readReminderOffer({ ...OFFER, letters: OFFER.letters.slice(0, 1) }), null)
  assert.equal(readReminderOffer({ ...OFFER, letters: [OFFER.letters[0], { ...OFFER.letters[1], name: '高梨' }] }), null)
  assert.equal(readReminderOffer({ ...OFFER, texts: [...OFFER.texts, '2通目'] }), null)
})

test('someone taken for no colleague has no text, and an offer that reaches nobody is none', () => {
  const steps = [OFFER.steps[0], { name: '2次承認', people: [{ name: null, seenAs: '森下 葵' }] }]
  assert.ok(readReminderOffer({ ...OFFER, steps, letters: OFFER.letters.slice(0, 1) }))
  assert.equal(readReminderOffer({ ...OFFER, steps }), null)
  assert.equal(readReminderOffer({ ...OFFER, steps: steps.slice(1), letters: [] }), null)
})

test('one part out of shape leaves the whole row off', () => {
  for (const bad of [{ hash: '' }, { times: [] }, { times: [{ from: 'soon', until: 'later' }] }, { steps: [] }, { via: ' ' }]) assert.equal(readReminderCard({ is: 'offer', offer: { ...OFFER, ...bad } }), null, JSON.stringify(bad))
  assert.equal(readReminderCard({ is: 'permit', via: '連絡ツール', needs: 'mail' }), null)
  assert.equal(readReminderCard(undefined), null)
  assert.deepEqual(readReminderCard({ is: 'none', why: 'x' }), { is: 'none' })
})

test('the times in one line name each day once', () => {
  assert.equal(reminderTimes([{ from: '2026-12-16T09:00', until: '2026-12-16T11:00' }, { from: '2026-12-16T16:00', until: '2026-12-16T18:00' }, { from: '2026-12-17T09:30', until: '2026-12-17T11:00' }]),
    '12/16（水）9:00〜11:00・16:00〜18:00、12/17（木）9:30〜11:00')
})

test('a time says what came of it for each person, and never calls one of unknown delivery sent', () => {
  const time = { from: '2026-12-16T09:00', until: '2026-12-16T11:00', over: true, why: null }
  assert.equal(reminderOutcome({ ...time, sends: [{ to: '柏木', state: 'sent', why: null }, { to: '森下', state: 'not_sent', why: '相手に送れなかったため' }] }), '柏木さんへ送りました、森下さんへは送っていません（相手に送れなかったため）')
  assert.doesNotMatch(reminderOutcome({ ...time, sends: [{ to: '柏木', state: 'unknown', why: null }] }), /送りました/)
})

test('on the task list it is one line: whose turn and the next time, that no more goes, or why it stopped', () => {
  const day = (d: string) => (d === '2026-12-16' ? '明日' : d)
  const going: Extract<ReminderRow, { is: 'going' }> = { is: 'going', steps: OFFER.steps, turn: { step: 1, people: ['森下'] }, next: { from: '2026-12-16T09:00', until: '2026-12-16T11:00' }, enough: false }
  assert.equal(reminderRowText(going, day), '2次承認・森下さんの承認を待っています・次の催促は 明日 9:00〜11:00')
  assert.equal(reminderRowText({ ...going, turn: null, next: null }, day), '承認を待っています・これより後の催促はありません')
  assert.match(reminderRowText({ ...going, enough: true }, day), /・いまの番の人には、もう催促しません$/)
  assert.equal(reminderRowText({ is: 'before_number' }, day), '番号が入ると、催促が始まります')
  assert.equal(reminderRowText({ is: 'ended', why: '「済。承認」になっていたので、催促を止めました。' }, day), '「済。承認」になっていたので、催促を止めました')
  assert.equal(reminderRowText({ is: 'ended', why: '任された回が終わったので、これより後の催促は送りません。まだ済んでいないかもしれません。' }, day), '任された回が終わったので、これより後の催促は送りません')
})
