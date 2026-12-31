/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 任せた催促 (client/shared/reminder-views.ts): the box on a request's card (BrowserWriteCard.tsx with the
// calls of its `reminders` faked) and 「任せた催促」 as a record shows it (ReminderPanel.tsx). Fictional data only; nothing is sent.
// `?at=card` (default): the card waiting for ［申請する］. `?one=1`: one person approves. `?permit=hear|send`: not allowed yet.
// `?off=1`: they turned the box off the last time. `?old=1`: main hands over nothing about it (an older server).
// `?unsent=1`: the request went, the 催促 could not be kept. `?refuse=1`: a corrected text is refused.
// `?ask=1`: the site names the steps alone, and one has two people. `?names=1`: it names the steps alone.
// `?stranger=1`: one on the site is no colleague ACB knows. `?many=1`: eight steps, three with people to approve.
// `?few=1`: the server warns that the times may not reach everyone.
// `?unseen=1` (with `off`): whom it goes to could not be checked on the site.
// `?at=record`: `?used=1` the texts are used up, someone got none; `?ended=1` it stopped, with what is left. `?theme=dark`. Calls are kept in `window.__calls`.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { BrowserWriteCard } from '../src/features/browser-plans/components/BrowserWriteCard'
import type { ReminderCalls } from '../src/features/browser-plans/api'
import { ReminderPanel } from '../src/shared/ui/reminders/ReminderPanel'
import { appCardElement } from '../src/features/chat/appCardViews'
import { REMINDER_CARD } from '../shared/reminder-card'
import { CHASE_CARD } from '../shared/chase-card'
import type { BrowserWriteGetResult, BrowserWriteView } from '../shared/browser-line-writes'
import type { ReminderCard, ReminderChange, ReminderNeed, ReminderOffer, ReminderOnRecord, ReminderStepShown } from '../shared/reminder-views'
import type { ReminderTime } from '../../shared/core/entrusted-reminders'
import { installElectronAPI } from './ui/fixtures/electron-api'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const has = (name: string) => params.get(name) === '1'
const calls: string[] = []
;(window as unknown as { __calls: string[] }).__calls = calls
installElectronAPI({})

const VIA = 'Slack'
const MEMBERS = ['柏木', '森下', '野々村', '高梨', '小田'].map((name, i) => ({ id: `u${i}`, name }))
const STEPS: ReminderStepShown[] = has('one') || has('names')
  ? [{ name: '承認', people: [{ name: '柏木', seenAs: '柏木 透' }] }]
  : [
    { name: '1次承認', people: [{ name: '柏木', seenAs: '柏木 透' }] },
    { name: '2次承認', people: [{ name: '森下', seenAs: '森下 葵' }, ...(has('many') ? [] : [{ name: '野々村', seenAs: '野々村 直' }])], ...(has('ask') ? { unnamed: 'ask' as const } : {}) },
    { name: '最終承認', people: [{ name: has('stranger') ? null : '高梨', seenAs: '高梨 圭' }] },
  ]
const SKIPPED: ReminderOffer['skipped'] = has('many')
  ? [{ name: '所属長', why: 'nobody' }, { name: '本部長', why: 'nobody' }, { name: '役員', why: 'nobody' }, { name: '法務', why: 'only_look' }, { name: '経理', why: 'only_look' }]
  : has('names') ? [{ name: '社長承認', why: 'nobody' }] : []
const TIMES: ReminderTime[] = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21'].map(d => ({ from: `${d}T10:00`, until: `${d}T12:00` }))
const SUBJECT = '業務委託契約（みほん食品）'
// `?text=b`: the texts that say they come by themselves. `?text=name`: with the mark for whom it goes to.
const SAYS = params.get('text') === 'b' ? '\n（承認されるまで、自動でお知らせしています）' : ''
const TO = params.get('text') === 'name' ? '{相手}さん、' : ''
const TEXTS = [`${TO}お疲れさまです。『${SUBJECT}』の承認をお願いできますでしょうか。行き違いでしたらすみません。${SAYS}`, `${TO}お疲れさまです。『${SUBJECT}』の件、お手すきの時に承認をお願いできますでしょうか。行き違いでしたらすみません。${SAYS}`]

// The server's part, faked: the texts filled in for everyone, and a hash of all of it.
type Content = Pick<ReminderOffer, 'texts' | 'times' | 'waitHours' | 'steps'>
const START: Content = { texts: TEXTS, times: TIMES, waitHours: 12, steps: STEPS }
const offer = (c: Content): ReminderOffer => ({
  ...c, via: VIA, hash: `h${[...JSON.stringify(c)].reduce((n, x) => (n * 31 + x.charCodeAt(0)) % 1_000_003, 7)}`,
  // Of several where one settles it, the chosen one's alone: the card takes no other.
  letters: c.steps.flatMap((s, step) => s.people.flatMap(({ name }, i) => (name === null || (typeof s.unnamed === 'object' && s.unnamed.to !== null && s.unnamed.to !== i) ? [] : [{ step, name, texts: c.texts.map(t => t.split('{相手}').join(name).split('{段}').join(s.name)) }]))),
  on: !has('off'), watchesSource: true, stepNamesOnly: has('names') || has('ask'), skipped: SKIPPED, members: MEMBERS, warnings: has('few') ? ['この回数だと、2次承認より後の人には届かないかもしれません。'] : [],
  ...(has('unseen') ? { notSeen: 'だれを通るかを、サイトの画面で確かめられませんでした。' } : {}),
})
const changed = (o: ReminderOffer, change: ReminderChange): ReminderOffer => offer({
  texts: o.texts, times: o.times, waitHours: o.waitHours, ...('step' in change ? {} : change),
  steps: 'step' in change ? o.steps.map((s, i) => (i !== change.step ? s : 'to' in change ? { ...s, unnamed: { to: change.to } }
    : { ...s, people: s.people.map((p, k) => (k === change.person ? { ...p, name: MEMBERS.find(m => m.id === change.member)?.name ?? null } : p)) })) : o.steps,
})
const onRecord = (o: ReminderOffer, more: Partial<ReminderOnRecord> = {}): ReminderOnRecord => ({
  next: (more.rounds ?? o.times.map(t => ({ ...t, over: false }))).find(r => !r.over) ?? null,
  id: 'r1', about: '研修の契約', via: VIA, steps: STEPS, turn: null, rounds: o.times.map(t => ({ ...t, over: false, why: null, sends: [] })), letters: o.letters, answered: [], notes: [], looked: null, ended: null, again: null, ...more,
})
const REFUSED = '文が長すぎます。短くしてください。'

function Card() {
  const [ports] = useState(() => {
    let sent = false
    let row: ReminderCard | null = has('old') ? null : has('none') ? { is: 'none' }
      : params.get('permit') ? { is: 'permit', via: VIA, needs: params.get('permit') as ReminderNeed } : { is: 'offer', offer: offer(START) }
    const view = (): BrowserWriteView => ({
      title: 'ブラウザ操作：契約の申請', siteLabel: 'shinsei.example.test', phase: sent ? 'finished' : 'running', values: [],
      sentences: ['契約の申請を1件出します'], card: null, readAt: null, contentHash: null, message: null,
      result: sent ? { outcome: 'succeeded', headline: '申請しました。受付番号 R-1042', done: [], notDone: [], unknown: [], byHand: [], confirm: null } : null,
      ...(sent ? {} : { press: { seq: 7, does: '送る（作る・保存する）', address: '/api/requests', verb: '申請する', items: [{ label: '件名', value: '業務委託契約（みほん食品）', byAi: false }, { label: '金額', value: '1,200,000 円', byAi: false, money: true, sent: '1200000' }] } }),
      ...(row ? { reminders: row } : {}),
    })
    const answer = (): BrowserWriteGetResult => ({ ok: true, view: view() })
    const reminders: ReminderCalls = {
      press: async (seq, choice) => {
        calls.push(`press ${seq} ${choice ? choice.hash : 'none'}`)
        sent = true
        if (!choice) row = null
        else if (row?.is === 'offer' && !has('unsent')) row = { is: 'on', reminder: onRecord(row.offer) }
        return answer()
      },
      revise: async (hash, change) => {
        calls.push(`revise ${hash}`)
        if (has('refuse')) return { ok: false, message: REFUSED }
        if (row?.is === 'offer') row = { is: 'offer', offer: changed(row.offer, change) }
        return answer()
      },
      permit: async needs => { calls.push(`permit ${needs}`); row = { is: 'offer', offer: offer(START) }; return answer() },
      entrust: async hash => { calls.push(`entrust ${hash}`); if (row?.is === 'offer') row = { is: 'on', reminder: onRecord(row.offer) }; return answer() },
      stop: async id => { calls.push(`stop ${id}`); if (row?.is === 'on') row = { is: 'on', reminder: { ...row.reminder, ended: '催促を止めました。', again: offer(START) } }; return answer() },
    }
    const answers = {
      confirmBrowserWriteValue: async () => answer(), confirmBrowserWrite: async () => answer(), allowBrowserWrite: async () => answer(),
      pressBrowserWrite: async (_c: string, _id: string, seq: number, yes: boolean) => { calls.push(`pressBrowserWrite ${seq} ${yes}`); sent = yes; return answer() },
    }
    return { reads: { getBrowserWriteCard: async () => answer() }, answers, reminders }
  })
  return <BrowserWriteCard companyId="co-preview" cardId={`bf_${'5d'.repeat(16)}`} readCard={() => null} ports={ports} />
}

function Record() {
  const rest = offer({ ...START, times: TIMES.slice(2) })
  const went = TIMES.map((t, i) => ({ ...t, over: i < 2, why: i === (has('resumed') ? 0 : 1) ? 'PC で様子を確かめられなかったため' : null, sends: i === (has('resumed') ? 1 : 0) ? [{ to: '柏木', state: 'sent' as const, why: null }] : [] }))
  const start = onRecord(rest, { rounds: went, looked: '2026-12-17T14:05', turn: has('one') ? { step: 0, people: ['柏木'] } : { step: 1, people: ['森下', '野々村'] }, answered: has('one') ? [] : ['柏木'], ...(has('used') ? { notes: ['森下さんへの催促は、用意した2通を送り終えました。これ以上は送りません。', '高梨さんには、まだ1通も送っていません。'] } : {}) })
  const [reminder, setReminder] = useState(has('ended') ? { ...start, ended: '期限が変わったので、催促を止めました。続けるときは、新しい文で任せてください。', again: rest } : start)
  const done = (name: string, next: ReminderOnRecord) => { calls.push(name); setReminder(next); return Promise.resolve(null) }
  return <ReminderPanel reminder={reminder} ports={{
    stop: id => done(`stop ${id}`, { ...reminder, ended: '催促を止めました。', again: rest }),
    entrust: hash => done(`entrust ${hash}`, { ...start, id: 'r2' }),
    revise: (hash, change) => done(`revise ${hash}`, { ...reminder, again: changed(reminder.again ?? rest, change) }),
  }} />
}

/** `?at=chat`: what `reminders_show` puts into a reply. `&gone=1`: it is not to be seen any more. */
function InChat() {
  return appCardElement({ type: REMINDER_CARD.partType, data: { id: 'c1', companyId: 'co-preview', recordId: 'request-000001' } }, 'c1')
}
if (params.get('at') === 'chat') {
  let shown = has('gone') ? [] : [onRecord(offer(START), { turn: { step: 0, people: ['柏木'] } })]
  installElectronAPI({
    getRecordReminders: async () => shown,
    actOnRecordReminder: async (_c, _r, act) => { calls.push(JSON.stringify(act)); shown = shown.map(r => ({ ...r, ended: '催促を止めました。' })); return null },
  })
}

/** `?at=chase`: `chase_offer`'s card. The first press finds the server would send something else. */
function Chase() {
  return appCardElement({ type: CHASE_CARD.partType, data: { id: 'chase-1', companyId: 'co-preview' } }, 'chase-1')
}
if (params.get('at') === 'chase') {
  let shown = offer(START)
  installElectronAPI({
    getChaseCard: async () => ({ is: 'offer', title: '研修の契約', number: 'R-1042', stateLabel: '承認待ち', pictures: [], offer: shown }),
    actOnRecordReminder: async (_c, _r, act) => {
      calls.push(act.do)
      shown = offer({ ...START, waitHours: 24 })
      return '内容が変わりました。もう一度確かめて、押してください。まだ任せていません。'
    },
  })
}

createRoot(document.getElementById('root')!).render(
  <main className="min-h-screen bg-bg p-8 text-text"><section className="mx-auto max-w-xl">{params.get('at') === 'record' ? <Record /> : params.get('at') === 'chase' ? <Chase /> : params.get('at') === 'chat' ? <InChat /> : <Card />}</section></main>,
)
