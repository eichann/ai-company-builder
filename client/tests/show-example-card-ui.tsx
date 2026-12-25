/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 「やって見せてください」 (client/shared/browser-show/example-card.ts; owner decisions 2026-12-23): the AI's
// card in a consultation. The fake main holds one recording and lists each press it received, so the spec checks that
// only presses act — start, stop, a line deleted, send — and that the card ends saying the AI goes on. Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { SHOW_EXAMPLE_PART_TYPE, SHOW_EXAMPLE_WORDS, type ShowExampleCardRef } from '../shared/browser-show/example-card'
import type { BrowserRecordingView } from '../shared/browser-recorder'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const HOST = 'shop.example.test'
const card: ShowExampleCardRef = {
  id: '1', companyId: 'co-preview', conversationId: 'conv-preview', host: HOST, test: 'none',
  lines: [{ who: 'admin', words: 'このサイトを AI に変えてもらう許可（変えてよい）が、まだありません。管理者に付けてもらってください。' }],
  asked: '管理者にお願いしました。使えるようになったら、もう一度頼んでください。',
  at: '2026-12-23T01:00:00.000Z',
  // `?hold=1`: the window stops every send; `?hold=login`: its site asks for a login first.
  ...(new URLSearchParams(location.search).get('hold') ? { hold: true as const } : {}),
}
const review = (ids: number[]): BrowserRecordingView => ({
  state: 'review', host: HOST, message: null,
  notes: ['ボタンや欄の見出しに、お客さまなどの名前が入っていることがあります。', '送った記録は、あなたと管理者だけが見られます。'],
  titles: { lines: `送る前に確かめてください（${HOST}）`, words: '伏せる言葉', hosts: 'ほかのサイト' },
  lines: ids.map(id => ({ id, kind: id === 1 ? 'ページ' : '入力', text: id === 1 ? '/orders/new を開いた' : '「件名」に 値1 を入れた', estimated: null })),
  words: [], hosts: [],
} as unknown as BrowserRecordingView)

let report: (line: string) => void = () => {}
let changed: (change: { companyId: string }) => void = () => {}
let view: BrowserRecordingView = { state: 'none', message: null, notes: [] }
installElectronAPI({
  onBrowserChanged: listener => { changed = listener; return () => {} },
  openBrowserSite: async (companyId, host) => { report(`窓を開く ${companyId} ${host}`); return { ok: true } },
  showExample: async (companyId, conversationId, call) => {
    // `?window=closed`: the recording ended with the site's window (the member closed it).
    if (call.kind === 'get' && view.state === 'recording' && new URLSearchParams(location.search).get('window') === 'closed') view = { state: 'none', message: null, notes: [] }
    report(`${companyId} ${conversationId} ${JSON.stringify(call)}`)
    // `?elsewhere=1`: another card's recording is under way, as main tells this one.
    if (call.kind === 'get' && new URLSearchParams(location.search).get('elsewhere')) return { ok: true, view: { state: 'none', message: SHOW_EXAMPLE_WORDS.elsewhere, notes: [] } }
    if (call.kind === 'start') view = new URLSearchParams(location.search).get('hold') === 'login'
      ? { state: 'opened', host: HOST, notes: ['まだ止めていません。ログインだけしてください。'] } : { state: 'recording', host: HOST, lines: 0, notes: [], ...(call.hold ? { held: true } : {}) }
    if (call.kind === 'begin') view = { state: 'recording', host: HOST, lines: 0, notes: [], held: true }
    if (call.kind === 'stop') view = review([1, 2])
    if (call.kind === 'edit') view = review([1])
    if (call.kind === 'send') view = { state: 'none', message: null, notes: [] }
    if (call.kind === 'discard') view = { state: 'none', message: null, notes: [], ...(new URLSearchParams(location.search).get('ended') === 'elsewhere' ? {} : { dropped: { writes: 1 } }) }
    return { ok: true, view }
  },
})

const message: UIMessage = {
  id: 'm', role: 'assistant',
  parts: [
    { type: 'text', text: '試験用の区分が無いとのことなので、本当に送られる1件として見せてください。' },
    { type: SHOW_EXAMPLE_PART_TYPE, id: 'browser-show-example-1', data: card },
  ] as UIMessage['parts'],
}

if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.classList.add('dark')

// The spec's: main tells something of the showing under way; the site's window goes by itself, and main says so.
Object.assign(window, { told: (note: string) => { if (view.state === 'recording') view = { ...view, notes: ['1行', note] }; changed({ companyId: 'co-preview' }) }, windowGone: () => { view = { state: 'none', message: 'サイトの窓が閉じたので、記録を捨てました。', notes: [] }; changed({ companyId: 'co-preview' }) } })

function Preview() {
  const [presses, setPresses] = useState<string[]>([])
  report = line => setPresses(p => [...p, line])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-caption text-text-muted">表示確認用の人工データ。本番の記録は送りません。</p>
      <section className="mx-auto max-w-xl"><AssistantMessageParts parts={message.parts} isStreaming={false} markdown /></section>
      <ul aria-label="受け取った押し">{presses.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
