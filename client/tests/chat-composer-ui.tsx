/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import i18n from '../src/i18n'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { ChatInput } from '../src/features/chat/components/ChatComposer'
import { OperatorReply } from '../src/features/browser-plans/components/OperatorReply'
import { useOperatorQuestion } from '../src/features/browser-plans/hooks/useOperatorQuestion'
import type { SlashCommandItem } from '../src/features/chat/components/SlashCommandDropdown'
import { STEER_PART_TYPE } from '../shared/steer'

// Preview page for the composer: the next-prompt suggestion as ghost text in
// the input (→ / Tab accepts, Esc or other text dismisses), and an extra
// instruction sent while the AI worked, in the transcript. Synthetic data
// only; no Electron API is used. `?theme=dark` for dark mode,
// `?suggestion=<text>` to change the suggestion, `?disabled=1` to start with
// the input locked (「入力を有効にする」 unlocks it). Three skills answer `/`;
// `?question=1`: an AI at work on a site waits with a question (`&writing=1`: while the member writes);
// what was sent and how many attachments wait are shown under the input.

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
void i18n.changeLanguage('ja')

const parts: UIMessage['parts'] = [
  { type: 'text', text: '営業部/提案書/ の資料を確認して、A社向けの提案書の骨子を作ります。' },
  { type: 'dynamic-tool', toolName: 'Read', toolCallId: 'read-1', state: 'output-available', input: { file_path: '営業部/実績/2025_実績.md' }, output: '…' } as UIMessage['parts'][number],
  { type: STEER_PART_TYPE, id: 'steer-preview', data: { id: 'preview', text: '価格表は10月改定版を使ってください' } } as UIMessage['parts'][number],
  { type: 'dynamic-tool', toolName: 'Read', toolCallId: 'read-2', state: 'output-available', input: { file_path: '営業部/価格表/2026-10.xlsx' }, output: '…' } as UIMessage['parts'][number],
  { type: 'text', text: '承知しました。価格は10月改定版の価格表に合わせました。骨子は次のとおりです。\n\n1. 課題の整理\n2. 導入効果（昨年度実績から）\n3. 価格とスケジュール\n\nこのまま本文まで書き進めますか？' },
]

const slashCommands: SlashCommandItem[] = [
  { command: 'monthly-report', name: '月次レポート', description: '売上と経費をまとめる' },
  { command: 'proposal', name: '提案書', description: '提案書の骨子を作る' },
  { command: 'press-release', name: 'プレスリリース' },
]

let waits = params.get('question') === '1'
const replies: string[] = []
;(window as unknown as { __replies: string[] }).__replies = replies
const operatorPort = {
  getOperatorQuestion: async (_c: string, s: string) => (s !== 's' ? new Promise<null>(() => {}) : waits ? { id: 'q-1', host: 'yasumi.example.test', question: '承認者は、どちらにしますか？', options: ['見本 花子（課長）', '見本 太郎（部長）'], nothingSent: true, until: '' } : null),
  replyToOperator: async (_c: string, _s: string, _id: string, text: string) => { replies.push(text); waits = false; return { ok: true as const } },
}

function Preview() {
  const [conversation, setConversation] = useState('s')
  const operator = useOperatorQuestion({ companyId: 'c', conversationId: conversation, enabled: true, writing: () => params.get('writing') === '1', port: operatorPort })
  const [suggestion, setSuggestion] = useState<string | null>(params.get('suggestion') ?? 'はい、本文まで書いてください')
  const [sent, setSent] = useState<string | null>(null)
  const [sentWith, setSentWith] = useState('')
  const [attachments, setAttachments] = useState(0)
  const [disabled, setDisabled] = useState(params.get('disabled') === '1')
  return (
    <main className="min-h-screen bg-white dark:bg-zinc-900 text-gray-900 dark:text-zinc-100 flex flex-col">
      <p className="text-xs text-gray-500 dark:text-zinc-400 px-4 pt-3">表示確認用の人工データ。本番の相談には接続しません。</p>
      <div className="flex-1 max-w-3xl w-full mx-auto px-4 py-4 space-y-6">
        <div className="flex justify-end"><div className="rounded-2xl rounded-br-md px-4 py-3 text-[14px] bg-primary text-on-primary">A社向けの提案書の骨子を作ってください</div></div>
        <div className="max-w-[85%]"><AssistantMessageParts parts={parts} isStreaming={false} markdown /></div>
        {sent && <div className="flex justify-end"><div className="rounded-2xl rounded-br-md px-4 py-3 text-[14px] bg-primary text-on-primary">{sent}</div></div>}
      </div>
      <div className="max-w-3xl w-full mx-auto border-t border-gray-200 dark:border-zinc-800">
        {operator.question && <OperatorReply question={operator.question} companyId="c" conversationId="s" replying={operator.replying} setAside={operator.setAside} port={operatorPort} />}
        <div className="p-4 pb-7" hidden={operator.replying}>
          <ChatInput
            onSend={(text, images, paths) => {
              setSent(text)
              setSuggestion(null)
              setSentWith(`画像 ${images?.length ?? 0} 件、ファイル ${(paths ?? []).join(', ') || 'なし'}`)
            }}
            disabled={disabled}
            placeholder={i18n.t('chat.inputPlaceholder')}
            hint={suggestion ? i18n.t('chat.suggestionHint') : i18n.t('chat.inputHint')}
            suggestion={suggestion}
            onSuggestionCleared={() => setSuggestion(null)}
            slashCommands={slashCommands}
            onAttachmentsChange={setAttachments}
          />
          <p className="mt-6 text-xs text-gray-500 dark:text-zinc-400" data-testid="composer-state">
            添付 {attachments} 件{sentWith && `／送信：${sentWith}`}
          </p>
          {params.get('question') === '1' && <button type="button" className="text-xs underline" onClick={() => setConversation('s2')}>別の相談へ</button>}
          {disabled && <button type="button" className="text-xs underline" onClick={() => setDisabled(false)}>入力を有効にする</button>}
        </div>
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
