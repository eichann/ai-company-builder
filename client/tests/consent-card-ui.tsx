/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the chat's 「許可が要ります」 card: a finished reply whose two drafts were refused for one permission.
// `?say=0` = a place with no composer to send through; `?fail=1` = the consent screen cannot be opened.
import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { ReviewActionsContext } from '../src/features/chat/review-context'
import { useAppStore } from '../src/stores/appStore'
import { installElectronAPI } from './ui/fixtures/electron-api'

const params = new URLSearchParams(location.search)
useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const asked: string[][] = []
installElectronAPI({
  startConsent: async (...args: string[]) => {
    asked.push(args)
    ;(window as unknown as { consentAsked: string[][] }).consentAsked = asked
    return params.get('fail') === '1' ? { success: false, error: 'ブラウザを開けませんでした。' } : { success: true }
  },
})

// As Claude Code's provider hands a refusal on: already parsed.
const refused = { error: 'Slack で送るには、Slack の「返事を送る許可」が要ります（設定 → Slack）。何も送っていません。', code: 'SLACK_CONSENT_NEEDED', consent: { provider: 'slack', feature: 'reply' } }
const draft = (toolCallId: string) => ({ type: 'dynamic-tool', toolCallId, toolName: 'mcp__acb_records__colleague_message_draft', state: 'output-available', input: {}, output: refused })
const parts = [draft('t1'), draft('t2'), { type: 'text', text: '下書きを作れませんでした。' }] as unknown as UIMessage['parts']

function Preview() {
  const [said, setSaid] = useState<string[]>([])
  const actions = useMemo(() => ({ confirm: () => {}, requestChanges: () => {}, ...(params.get('say') === '0' ? {} : { say: (text: string) => setSaid(was => [...was, text]) }) }), [])
  return (
    <main className="min-h-screen bg-white p-8 text-gray-900">
      <p className="mb-4 text-xs text-gray-500">表示確認用の人工データ。本番の相談には接続しません。</p>
      <section className="mx-auto max-w-xl">
        <ReviewActionsContext.Provider value={actions}>
          <AssistantMessageParts parts={parts} isStreaming={false} markdown />
        </ReviewActionsContext.Provider>
      </section>
      {said.map((text, i) => <p key={i} data-said>{text}</p>)}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
