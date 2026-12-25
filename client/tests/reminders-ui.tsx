/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 任せた催促 (client/shared/reminder-views.ts): the box on a request's card (BrowserWriteCard.tsx with the
// calls of its `reminders` faked) and 「任せた催促」 as a record shows it (ReminderPanel.tsx). Fictional data only; nothing is sent.
// `?at=card` (default): the card waiting for ［申請する］. `?one=1`: one person approves. `?permit=hear|send`: not allowed yet.
// `?off=1`: they turned the box off the last time. `?old=1`: main hands over nothing about it (an older server).
// `?unsent=1`: the request went, the 催促 could not be kept. `?refuse=1`: a corrected text is refused.
// `?few=1`: the server warns that the times may not reach everyone.
// `?at=record`: `?used=1` the texts are used up, someone got none; `?ended=1` it stopped, with what is left. `?theme=dark`. Calls are kept in `window.__calls`.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { BrowserWriteCard, type ReminderCalls } from '../src/features/browser-plans/components/BrowserWriteCard'
import { ReminderPanel } from '../src/shared/ui/reminders/ReminderPanel'
import type { BrowserWriteGetResult, BrowserWriteView } from '../shared/browser-line-writes'
import type { ReminderCard, ReminderNeed, ReminderOffer, ReminderOnRecord, ReminderStep, ReminderTime } from '../shared/reminder-views'
import { installElectronAPI } from './ui/fixtures/electron-api'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const has = (name: string) => params.get(name) === '1'
const calls: string[] = []
;(window as unknown as { __calls: string[] }).__calls = calls
installElectronAPI({})

const VIA = 'Slack'
const STEPS: ReminderStep[] = has('one')
  ? [{ name: '承認', people: [{ name: '柏木', seenAs: '柏木' }] }]
  : [
    { name: '1次承認', people: [{ name: '柏木', seenAs: '柏木 透' }] },
    { name: '2次承認', people: [{ name: '森下', seenAs: '森下 葵' }, { name: '野々村', seenAs: '野々村 直' }] },
    { name: '最終承認', people: [{ name: '高梨', seenAs: '高梨 圭' }] },
  ]
const TIMES: ReminderTime[] = [
  { from: '2026-12-16T09:00', until: '2026-12-16T11:00' }, { from: '2026-12-16T16:00', until: '2026-12-16T18:00' }, { from: '2026-12-17T09:00', until: '2026-12-17T11:00' },
]
const TEXTS = ['{相手}さん、契約の申請の件です。まだ承認が終わっていないようです。ご確認をお願いできますか。', '{相手}さん、先日の契約の申請の件です。お手すきの時にご確認をお願いします。']

// The server's part, faked: the texts filled in for everyone, and a hash of all of it.
function offer(texts: string[], times = TIMES): ReminderOffer {
  const letters = STEPS.flatMap((s, step) => s.people.map(p => ({ step, name: p.name, texts: texts.map(t => t.split('{相手}').join(p.name).split('{段}').join(s.name)) })))
  return { hash: `h${texts.join('|').length}-${times.length}`, via: VIA, steps: STEPS, times, texts, letters, waitHours: 24, on: !has('off'), watchesSource: true, warnings: has('few') ? ['この回数だと、2次承認より後の人には届かないかもしれません。'] : [] }
}
const onRecord = (o: ReminderOffer, more: Partial<ReminderOnRecord> = {}): ReminderOnRecord => ({
  id: 'r1', via: VIA, steps: STEPS, turn: null, rounds: o.times.map(t => ({ ...t, over: false, why: null, sends: [] })), letters: o.letters, answered: [], notes: [], ended: null, again: null, ...more,
})
const REFUSED = '文が長すぎます。短くしてください。'

function Card() {
  const [ports] = useState(() => {
    let sent = false
    let row: ReminderCard | null = has('old') ? null
      : params.get('permit') ? { is: 'permit', via: VIA, needs: params.get('permit') as ReminderNeed } : { is: 'offer', offer: offer(TEXTS) }
    const view = (): BrowserWriteView => ({
      title: 'ブラウザ操作：契約の申請', siteLabel: 'shinsei.example.test', phase: sent ? 'finished' : 'running', values: [],
      sentences: ['契約の申請を1件出します'], card: null, readAt: null, contentHash: null, message: null,
      result: sent ? { outcome: 'succeeded', headline: '申請しました。受付番号 R-1042', done: [], notDone: [], unknown: [], byHand: [], confirm: null } : null,
      ...(sent ? {} : { press: { seq: 7, does: '送る（作る・保存する）', address: '/api/requests', verb: '申請する', items: [{ label: '件名', value: '業務委託契約（みほん食品）', byAi: false }, { label: '金額', value: '1,200,000 円', byAi: false }] } }),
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
      revise: async (hash, texts) => {
        calls.push(`revise ${hash}`)
        if (has('refuse')) return { ok: false, message: REFUSED }
        row = { is: 'offer', offer: offer(texts) }
        return answer()
      },
      permit: async needs => { calls.push(`permit ${needs}`); row = { is: 'offer', offer: offer(TEXTS) }; return answer() },
      entrust: async hash => { calls.push(`entrust ${hash}`); if (row?.is === 'offer') row = { is: 'on', reminder: onRecord(row.offer) }; return answer() },
      stop: async id => { calls.push(`stop ${id}`); if (row?.is === 'on') row = { is: 'on', reminder: { ...row.reminder, ended: '催促を止めました。', again: offer(TEXTS) } }; return answer() },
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
  const rest = offer(TEXTS, TIMES.slice(2))
  const went = [{ ...TIMES[0], over: true, why: null, sends: [{ to: '柏木', state: 'sent' as const, why: null }] }, { ...TIMES[1], over: true, why: 'PC で様子を見に行けなかったため', sends: [] }, { ...TIMES[2], over: false, why: null, sends: [] }]
  const start = onRecord(rest, { rounds: went, turn: has('one') ? { step: 0, people: ['柏木'] } : { step: 1, people: ['森下', '野々村'] }, answered: has('one') ? [] : ['柏木'], ...(has('used') ? { notes: ['森下さんへの催促は、用意した2通を送り終えました。これ以上は送りません。', '高梨さんには、まだ1通も送っていません。'] } : {}) })
  const [reminder, setReminder] = useState(has('ended') ? { ...start, ended: '期限が変わったので、催促を止めました。続けるときは、新しい文で任せてください。', again: rest } : start)
  const done = (name: string, next: ReminderOnRecord) => { calls.push(name); setReminder(next); return Promise.resolve(null) }
  return <ReminderPanel reminder={reminder} ports={{
    stop: id => done(`stop ${id}`, { ...reminder, ended: '催促を止めました。', again: rest }),
    entrust: hash => done(`entrust ${hash}`, { ...start, id: 'r2' }),
    revise: (hash, texts) => done(`revise ${hash}`, { ...reminder, again: offer(texts, TIMES.slice(2)) }),
  }} />
}

createRoot(document.getElementById('root')!).render(
  <main className="min-h-screen bg-bg p-8 text-text"><section className="mx-auto max-w-xl">{params.get('at') === 'record' ? <Record /> : <Card />}</section></main>,
)
