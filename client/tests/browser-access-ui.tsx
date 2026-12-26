/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 「サイトを使えるようにするお願い」 as a consultation draws it (client/shared/browser-access.ts): the AI's card, over
// a fake main that keeps the request's state. What reached main shows in `#calls`, what the conversation was sent in
// `#said`. `?who=admin`: the reader decides by themselves. `?sites=2`: two sites on one card. `?odd=1`: everything out of the
// ordinary at once. `?stop=1`: only an admin can settle it. `?ready=1`: usable already (`&on=1`: gone on before). `window.__acbAccess.decide('applied' | 'declined')`: decided elsewhere.
// Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { ReviewActionsContext } from '../src/features/chat/review-context'
import { useAppStore } from '../src/stores/appStore'
import { BROWSER_ACCESS_CARD, BROWSER_ACCESS_WORDS, type BrowserAccessAskState } from '../shared/browser-access'
import type { BrowserAccessRequestView } from '../../shared/types/browser-access-requests'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { accessPreview, accessRequest, accessSite, appliedBy, ASKS } from './ui/fixtures/browser-access'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })
const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const which = params.get('sites') === '2' ? [0, 1] : [0]
const decides = params.get('who') === 'admin'
const odd = params.get('odd') === '1'

const preview = accessPreview(which, {
  decides, ready: params.get('ready') === '1',
  ...(odd ? { sites: [accessSite(0, { personLevel: 'none', alike: [{ host: 'supplies.midorl.example', registered: true }], otherLetters: true })] } : {}),
  ...(params.get('stop') === '1' ? { stops: [{ code: 'off', words: '管理画面の「ブラウザ操作」で「使う」にしてください。' }] } : {}),
})
let request: BrowserAccessRequestView | null = null
let wentOn = params.get('on') === '1'
const changed = emitter<{ companyId: string }>()
let report: (line: string) => void = () => {}
const now = (): BrowserAccessAskState => (request ? { kind: 'asked', request, wentOn } : { kind: 'ask', preview, pcLabel: '山田さんの MacBook', wentOn })
installElectronAPI({
  onNotificationsChanged: changed.subscribe,
  myBrowserAccess: async (_companyId, _conversationId, call) => {
    if (call.kind !== 'read') report(JSON.stringify(call))
    if (call.kind === 'ask') request = accessRequest(which, { mine: true, ...(decides ? appliedBy('山田 花', { decidedBy: { userId: 'u-hana', name: '山田 花' } }) : {}) })
    if (call.kind === 'withdraw' && request) request = { ...request, state: 'withdrawn', card: null }
    if (call.kind === 'wentOn') wentOn = true
    return { ok: true, state: now() }
  },
})
Object.assign(window, { __acbAccess: { settle() {
  if (request?.card) request = { ...request, card: { ...request.card, ready: true } }
  changed.emit({ companyId: 'co-preview' })
}, decide(state: 'applied' | 'declined') {
  if (request) request = { ...request, ...appliedBy('佐藤 管理'), state }
  changed.emit({ companyId: 'co-preview' })
} } })

const message: UIMessage = {
  id: 'm', role: 'assistant',
  parts: [
    { type: 'text', text: 'このサイトは、会社でまだ使えません。下のカードから管理者に頼めます。' },
    { type: BROWSER_ACCESS_CARD.partType, id: 'browser-access-1', data: { id: 'card-1', companyId: 'co-preview', conversationId: 'conv-1', asks: which.map(i => ASKS[i]), at: '2026-12-26T01:00:00.000Z' } },
  ] as UIMessage['parts'],
}

function Preview() {
  const [calls, setCalls] = useState<string[]>([])
  const [said, setSaid] = useState<string[]>([])
  report = line => setCalls(c => [...c, line])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <section data-shot className="mx-auto max-w-xl">
        <ReviewActionsContext.Provider value={{ confirm: () => {}, requestChanges: () => {}, say: text => setSaid(s => [...s, text]) }}>
          <AssistantMessageParts parts={message.parts} isStreaming={false} markdown />
        </ReviewActionsContext.Provider>
      </section>
      <ul id="calls" className="mt-8 text-small text-text-muted">{calls.map((c, i) => <li key={i}>{c}</li>)}</ul>
      <ul id="said" className="text-small text-text-muted">{said.map((s, i) => <li key={i}>{s === BROWSER_ACCESS_WORDS.resume ? 'resume' : s}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
