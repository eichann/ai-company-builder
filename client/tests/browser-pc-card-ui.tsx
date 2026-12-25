/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 「ブラウザ操作を使う準備」 (client/shared/browser-pc-card.ts): the card in a reply whose AI could not use a
// site yet. The fake main holds this PC's registration (`?role=member`: an administrator has to confirm it;
// `?window=other`: a consultation's own window, whose presses main refuses). Fictional data only.
import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { ReviewActionsContext } from '../src/features/chat/review-context'
import { BROWSER_PC_WORDS, type BrowserPcView } from '../shared/browser-device'
import { BROWSER_NOT_READY_AI_WORDS } from '../shared/browser-not-ready'
import { BROWSER_PC_CARD, type BrowserPcCardRef } from '../shared/browser-pc-card'
import { installElectronAPI } from './ui/fixtures/electron-api'

const query = new URLSearchParams(location.search)
const pc = { state: (query.get('pc') ?? 'none') as BrowserPcView['state'] }
;(window as unknown as { pc: typeof pc }).pc = pc
const refused = { ok: false as const, message: BROWSER_PC_WORDS.notMainWindow }
const view = (): BrowserPcView => ({ state: pc.state, label: null, suggestedLabel: 'my-pc', lines: [] })
const other = query.get('window') === 'other'
let report: (line: string) => void = () => {}
installElectronAPI({
  getBrowserPc: async () => (other ? refused : { ok: true, view: view() }),
  registerBrowserPc: async (companyId, label) => {
    report(`登録 ${companyId} ${label}`)
    pc.state = query.get('role') === 'member' ? 'pending' : 'enabled'
    return { ok: true, view: view() }
  },
})

const agent = query.get('agent')
const why = (query.get('why') ?? 'register') as 'register' | 'waiting' | 'again' | 'cannot'
const card: BrowserPcCardRef = { id: '1', companyId: 'co-preview', conversationId: 'conv-preview', ...(agent ? { why: 'agent' as const, agent } : { why }), at: '2026-12-25T01:00:00.000Z' }
const message: UIMessage = {
  id: 'm', role: 'assistant',
  parts: [
    { type: 'dynamic-tool', toolCallId: 't', toolName: 'mcp__acb_browser__browser_browse', state: 'output-available', input: { site: 'shop.example.test' }, output: BROWSER_NOT_READY_AI_WORDS[agent ? 'agent' : why] },
    { type: 'text', text: 'サイトは開けていません。下のカードを見てください。' }, { type: BROWSER_PC_CARD.partType, id: 'browser-pc-1', data: card }] as UIMessage['parts'],
}
if (query.get('theme') === 'dark') document.documentElement.classList.add('dark')

function Preview() {
  const [lines, setLines] = useState<string[]>([])
  report = line => setLines(p => [...p, line])
  const actions = useMemo(() => ({ confirm: () => {}, requestChanges: () => {}, say: (text: string) => report(`送信 ${text}`), openBrowserPcCard: query.get('went') ? 'later' : '1' }), [])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <ReviewActionsContext.Provider value={actions}>
        <section className="mx-auto max-w-xl"><AssistantMessageParts parts={message.parts} isStreaming={false} markdown /></section>
      </ReviewActionsContext.Provider>
      <ul aria-label="受け取った押し">{lines.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
