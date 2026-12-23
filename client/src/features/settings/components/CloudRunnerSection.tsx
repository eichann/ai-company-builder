// Settings → 「クラウドで動かす」: the member connects their own AI subscription to their own cloud runner, so a 任せた仕事 can
// run while their PC is closed (client/shared/cloud-runner.ts). The browser does the connecting on the runner's page; the
// app never holds the login.
import { useState } from 'react'
import { SpinnerGap } from '@phosphor-icons/react'
import { Button, Callout, Card, SectionHeader } from '../../../shared/ui/primitives'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { CLOUD_RUNNER_DISCONNECT, CLOUD_RUNNER_WHY_TEXT, cloudRunnerSectionView } from '../../../../shared/cloud-runner'
import { useCloudRunner } from '../hooks/useCloudRunner'

export function CloudRunnerSection({ companyId }: { companyId: string }) {
  const { loadRef, data, error, unanswered, message, busy, waiting, connect, disconnect, reload } = useCloudRunner(companyId)
  const [confirming, setConfirming] = useState(false)
  const cut = <Button size="sm" variant="danger" disabled={busy} onClick={() => setConfirming(true)}>{CLOUD_RUNNER_DISCONNECT.button}</Button>
  const view = data ? cloudRunnerSectionView(data, Date.now()) : null

  return (
    <div ref={loadRef} className="space-y-5 px-8 pb-8 pt-7">
      <SectionHeader title="クラウドで動かす" description={CLOUD_RUNNER_WHY_TEXT} />
      {!data && !error ? (
        <div className="flex items-center gap-2 py-10 text-body text-text-muted"><SpinnerGap size={16} className="animate-spin" />読み込み中…</div>
      ) : !view ? (
        <div className="space-y-2">
          <Callout tone="danger" role="alert">{error}</Callout>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reload()}>もう一度</Button>
            {unanswered && cut}
          </div>
          {message && <p role="status" className="text-small text-text-muted">{message}</p>}
        </div>
      ) : (
        <Card className="space-y-3 p-5">
          {error && <Callout tone="warning" role="alert">{error}</Callout>}
          <p data-cloud-runner-state className="text-body text-text">{view.state}</p>
          {view.details.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-small text-text-muted">
              {view.details.map(d => <li key={d}>{d}</li>)}
            </ul>
          )}
          {view.connectLabel && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant={data?.setUp && data.connected ? 'ghost' : 'primary'} disabled={busy || waiting} onClick={() => void connect()}>{view.connectLabel}</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reload()}>読み直す</Button>
              {view.canDisconnect && cut}
            </div>
          )}
          {message && <p role="status" className="text-small text-text-muted">{message}</p>}
        </Card>
      )}
      <ConfirmDialog
        isOpen={confirming}
        danger
        title={CLOUD_RUNNER_DISCONNECT.title}
        message={CLOUD_RUNNER_DISCONNECT.message}
        confirmText={CLOUD_RUNNER_DISCONNECT.button}
        cancelText={CLOUD_RUNNER_DISCONNECT.cancel}
        onConfirm={() => { setConfirming(false); void disconnect() }}
        onCancel={() => setConfirming(false)}
      />
    </div>
  )
}
