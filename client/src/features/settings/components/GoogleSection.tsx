// Settings → 「Google」: the member allows ACB to read their calendar and the
// meeting notes, and later to send mail, with their own company Google account.
// The browser does the allowing; the app never holds anything of it.
import { lazy, Suspense, useState } from 'react'
import { SpinnerGap } from '@phosphor-icons/react'
import { Button, Callout, Card, SectionHeader } from '../../../shared/ui/primitives'
import { GOOGLE_ARCHIVE_STOP_TEXT, GOOGLE_ARCHIVE_TEXT, GOOGLE_DRIVE_OFF_TEXT, GOOGLE_DRIVE_TEXT, GOOGLE_FEATURE_LABEL, GOOGLE_PRACTICE_TEXT, GOOGLE_RENEW_MINUTES_TEXT, googleSectionView } from '../../../../shared/google'
import { useGoogle } from '../hooks/useGoogle'
import { googlePermissionKey } from '../../../shared/lib/googlePermission'
import { GoogleRelayCard } from './GoogleRelayCard'
import { DriveTrustedFolders } from './DriveTrustedFolders'
// Loaded when the section opens (the renderer's startup budget, scripts/check-bundle-size.mjs).
const CalendarOthersCard = lazy(() => import('./CalendarOthersCard').then(m => ({ default: m.CalendarOthersCard })))

export function GoogleSection({ companyId }: { companyId: string }) {
  const { loadRef, data, error, message, busy, waiting, connect, disconnect, setArchive, setDrive } = useGoogle(companyId)
  const [confirming, setConfirming] = useState(false)
  const view = data ? googleSectionView(data) : null

  return (
    <div ref={loadRef} className="space-y-5 px-8 pb-8 pt-7">
      <SectionHeader
        title="Google"
        description="あなたの Google アカウントで「Google で許可」をすると、ACB が予定と議事録を読めるようになります。メールは、あなたが画面で送るときだけ送ります。「受信を読む」は、許可したときだけ届いたメールをその場で読みます（中身は ACB に残しません）。Google Drive は、あなたが選んだファイルとフォルダだけを使います。機能ごとにオン・オフでき、いつでも「許可をやめる」で止められます。"
      />
      {!data && !error ? (
        <div className="flex items-center gap-2 py-10 text-body text-zinc-500"><SpinnerGap size={16} className="animate-spin" />読み込み中…</div>
      ) : !data || !view ? (
        <Callout tone="danger" role="alert">{error}</Callout>
      ) : (
        <>
          {data.practice && <Callout tone="info">{GOOGLE_PRACTICE_TEXT}</Callout>}
          {view.notice && <Callout tone="warning">{view.notice}</Callout>}
          <Card className="space-y-3 p-5">
            {view.account ? (
              <>
                <p className="text-body">許可した Google アカウント: <span className="font-medium">{view.account}</span></p>
                <div className="text-body">
                  <p className="text-zinc-500">許可していること</p>
                  <ul className="mt-1 list-disc pl-5">
                    {view.allowed.map(label => <li key={label}>{label}</li>)}
                  </ul>
                </div>
              </>
            ) : (
              <p className="text-body text-zinc-600 dark:text-zinc-300">まだ許可していません。</p>
            )}
            {view.canRenewMinutes && <p className="text-small text-zinc-500">{GOOGLE_RENEW_MINUTES_TEXT}</p>}
            {view.domainHint && (view.connectFeatures || view.canAddMail || view.canAddInbox || view.canRenewMinutes) && (
              <p className="text-small text-zinc-500">{view.domainHint}</p>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              {view.connectFeatures && (
                <Button size="sm" variant="primary" disabled={busy || waiting} onClick={() => void connect(view.connectFeatures!)}>Google で許可</Button>
              )}
              {view.canRenewMinutes && (
                <Button size="sm" disabled={busy || waiting} onClick={() => void connect(['minutes'])}>許可をし直す</Button>
              )}
              {view.canAddMail && (
                <Button size="sm" disabled={busy || waiting} onClick={() => void connect(['mail'])}>メールを送る許可も足す</Button>
              )}
              {view.canAddInbox && (
                <Button size="sm" disabled={busy || waiting} onClick={() => void connect(['inbox'])}>受信を読む許可も足す</Button>
              )}
              {view.canDisconnect && !confirming && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>許可をやめる</Button>
              )}
            </div>
            {confirming && (
              <div className="flex flex-wrap items-center gap-2 rounded-control bg-zinc-50 p-3 text-body dark:bg-white/[0.04]">
                <span>Google の許可をやめますか？ ACB は予定や議事録を読めなくなり、メールも送れなくなります。</span>
                <Button size="sm" variant="primary" disabled={busy} onClick={async () => { await disconnect(); setConfirming(false) }}>許可をやめる</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>やめない</Button>
              </div>
            )}
            {message && <p role="status" className="text-small text-zinc-600 dark:text-zinc-300">{message}</p>}
          </Card>
          {/* Shown without a permission too: a list kept from before stays removable. */}
          <Suspense fallback={null}><CalendarOthersCard companyId={companyId} /></Suspense>
          {view.archive && (
            <Card className="space-y-2 p-5" data-testid="google-archive">
              <p className="text-body font-medium">{GOOGLE_FEATURE_LABEL.inbox_archive}</p>
              <p className="text-small text-zinc-500">{GOOGLE_ARCHIVE_TEXT}</p>
              {view.archive !== 'allow' && <p className="text-small text-zinc-500">{GOOGLE_ARCHIVE_STOP_TEXT}</p>}
              <p className="text-small">{view.archive === 'on' ? 'いまは：使っています' : view.archive === 'resume' ? 'いまは：オフにしています' : 'いまは：使っていません'}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {view.archive === 'allow' && (
                  <Button size="sm" disabled={busy || waiting} onClick={() => void connect(['inbox_archive'])}>許可する</Button>
                )}
                {view.archive === 'resume' && (
                  <Button size="sm" disabled={busy} onClick={() => void setArchive(true)}>オンにする</Button>
                )}
                {view.archive === 'on' && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setArchive(false)}>やめる</Button>
                )}
              </div>
            </Card>
          )}
          {view.drive && (
            <Card className="space-y-2 p-5" data-testid="google-drive">
              <p className="text-body font-medium">{GOOGLE_FEATURE_LABEL.drive}</p>
              <p className="text-small text-zinc-500">{GOOGLE_DRIVE_TEXT}</p>
              {view.drive !== 'allow' && <p className="text-small text-zinc-500">{GOOGLE_DRIVE_OFF_TEXT}</p>}
              <p className="text-small">{view.drive === 'on' ? 'いまは：使っています' : view.drive === 'resume' ? 'いまは：オフにしています' : 'いまは：まだ許可していません（初めて使うときにも聞きます）'}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {view.drive === 'allow' && (
                  <Button size="sm" disabled={busy || waiting} onClick={() => void connect(['drive'])}>許可する</Button>
                )}
                {view.drive === 'resume' && (
                  <Button size="sm" disabled={busy} onClick={() => void setDrive(true)}>オンにする</Button>
                )}
                {view.drive === 'on' && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setDrive(false)}>オフにする</Button>
                )}
              </div>
              {view.drive === 'on' && <DriveTrustedFolders companyId={companyId} />}
            </Card>
          )}
          {/* Remounted when the permission changes (after ［許可する］ in the browser): it reads its view again. */}
          {data.available && (
            <GoogleRelayCard key={googlePermissionKey(data)} companyId={companyId} account={view.account} busy={busy} waiting={waiting} connect={connect} />
          )}
        </>
      )}
    </div>
  )
}
