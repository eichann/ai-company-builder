// ［クラウドで続ける］ (クラウド実行 Level 2): for a 「自動」 job whose run this PC holds now, the member hands it to their own
// cloud runner before closing the PC. The server decides (main asks it with the run's generation); refused, the run goes on here.
import { useState } from 'react'
import { Button } from '../../../shared/ui/primitives'
import { useInterval } from '../../../shared/hooks/useInterval'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { handJobRunToCloud, listContinuableJobRuns, type JobCloudPort } from '../api'

export function CloudHandOver({ companyId, jobId, port }: { companyId: string; jobId: string; port?: JobCloudPort }) {
  const [occurrenceId, setOccurrenceId] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Read when the row comes into view, then every 15 seconds while it is shown (main answers from what it holds: no server call).
  const read = () => void listContinuableJobRuns(companyId, port).then(list => setOccurrenceId(list.find(r => r.jobId === jobId)?.occurrenceId ?? null)).catch(() => undefined)
  const seen = useWhenVisible<HTMLSpanElement>(read)
  useInterval(read, said ? null : 15_000)

  if (said) return <span role="status" className="w-full text-small text-text-muted">{said}</span>
  if (!occurrenceId) return <span ref={seen} aria-hidden="true" />
  return (
    <span ref={seen} className="flex w-full items-center gap-2">
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
        setBusy(true)
        void handJobRunToCloud(companyId, occurrenceId, port).then(r => {
          setSaid(r.ok ? 'クラウドに渡しました。終わった分の続きから、あなたのクラウドの実行係が進めます（始まるまで10分ほどかかることがあります）。PC を閉じても大丈夫です。' : r.reason)
        }).catch(() => setSaid('いまはクラウドで続けられません。このまま PC で進めます。')).finally(() => setBusy(false))
      }}>クラウドで続ける</Button>
      <span className="text-small text-text-muted">いまこの PC で進めています。閉じる前に押すと、続きをクラウドで進めます。</span>
    </span>
  )
}
