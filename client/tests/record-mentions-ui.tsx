/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for records the AI names in a reply (`[件名](acb-record:<id>)`, client/shared/record-mentions.ts): two
// replies — one as the AI writes it now, one from history — naming a record the member reads (with a title of the AI's
// own in the brackets), records the server answers null for, a made-up id and an ordinary link. The fake main answers
// like `recordViews:topics` and lists each request; the page lists each record the screen asked to open. Fictional data.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { MarkdownMessage } from '../src/features/chat/components/MarkdownMessage'
import { useAppStore } from '../src/stores/appStore'
import { useCommandHandler } from '../src/shared/commands/commands'
import { installElectronAPI } from './ui/fixtures/electron-api'
import { markdownHtml } from '../src/features/chat/richReplyMarkdown'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const READABLE: Record<string, string> = { 'task-0000aa': '見積書を直す（サーバーの件名）', 'deal-0000bb': '株式会社サンプル' }
let report: (line: string) => void = () => {}
installElectronAPI({
  getConsultationTopics: async (_companyId, ids) => {
    report(`asked ${ids.join(',')}`)
    return { success: true, topics: Object.fromEntries(ids.map(id => [id, READABLE[id] ? { own: { id, title: READABLE[id], thing: 'task', typeLabel: null, kindName: 'やること' }, bundle: null } : null])) } as never
  },
})

const LATEST = [
  '[AIが付けた偽の件名](acb-record:task-0000aa) を進めましょう。',
  '別の会社の [社外秘の案件名](acb-record:task-otherco1)、持ち主だけの [個人のメモ](acb-record:task-ownonly1)、',
  'この人たちだけの [人事の件](acb-record:task-members1)、作り話の [ない記録](acb-record:not-a-record) もあります。',
  'ふつうのリンク：[説明](https://example.com/guide)',
].join('\n')
const PAST = '前回は [古い件名](acb-record:deal-0000bb) と [AIが付けた偽の件名](acb-record:task-0000aa) の話でした。'

// A rich reply's Markdown as its frame draws it (static HTML, richReplyMarkdown.tsx), for the spec to read.
;(window as unknown as { __acbRichHtml: () => string }).__acbRichHtml = () => markdownHtml(PAST, false)

if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.classList.add('dark')

function Preview() {
  const [lines, setLines] = useState<string[]>([])
  report = line => setLines(p => [...p, line])
  useCommandHandler('record.open', ({ recordId }) => report(`open ${recordId}`))
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-caption text-text-muted">表示確認用の人工データ。</p>
      <section aria-label="前の返事" className="mx-auto max-w-xl"><MarkdownMessage content={PAST} /></section>
      <section aria-label="いまの返事" className="mx-auto mt-4 max-w-xl"><MarkdownMessage content={LATEST} /></section>
      <ul aria-label="記録" className="mt-6">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
