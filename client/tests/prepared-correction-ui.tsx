/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for ［AI に直してもらう］ (src/features/chat/components/PreparedCorrection.tsx) with the real hook and store, in an
// InfoCard as a set's card puts the parts in place. `window.server` is the fake server and runner: `start()` answers the
// runner's claim, `end(left)` ends the correction, `break()` leaves it halfway, `givenBack()` started on the server and could not go on here, `refuse(words)` refuses the start.
// `?case=halted`: opened on one left halfway elsewhere (this PC has no words of it). `?theme=dark`. Fictional data only.
import { useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import type { PreparedChange, PreparedSetView } from '../../shared/types/prepared-press'
import { correctionAsks, correctionClaimed, correctionEnded } from '../src/features/chat/correctionAsks'
import { publishConsultationStatus } from '../src/features/chat/consultationStatusStore'
import { correctionAlerts, correctionLine, maySendCorrected } from '../src/features/chat/correctionStage'
import { useCorrection } from '../src/features/chat/hooks/useCorrection'
import { CorrectionButtons, CorrectionChanges, CorrectionField } from '../src/features/chat/components/PreparedCorrection'
import { InfoCard, MoreSection } from '../src/shared/ui/InfoCard'
import { Button } from '../src/shared/ui/primitives'
import { installElectronAPI } from './ui/fixtures/electron-api'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const CO = 'co-preview'

const mail = (price: string, more: string[] = []) => ['架空製作所 佐藤様', '', '本日はお時間をいただき、ありがとうございました。', `研修の費用は ${price}（税抜）で、1月から始められます。`, ...more, '', 'どうぞよろしくお願いいたします。'].join('\n')
const CHANGES: PreparedChange[] = [
  { slot: 'thanks', kind: 'mail', label: '件名', before: 'お打ち合わせのお礼', after: '本日のお礼と費用のご案内' },
  { slot: 'thanks', kind: 'mail', label: '本文', before: mail('150万円'), after: mail('120万円', ['4名様分の金額です。']) },
  { slot: 'thanks', kind: 'mail', label: '宛先', before: null, after: '鈴木 花子（suzuki@kakuu.example）' },
  { slot: 'deal', kind: 'operation', label: '金額', before: '1,500,000円', after: '1,200,000円' },
]
const plain = (runId: string): PreparedSetView => ({ runId, step: 'sample-sales__prepare', readiness: 'ready', hash: 'h', slots: [] })
const correcting = (working: boolean): PreparedSetView => ({ ...plain('run-b'), readiness: 'preparing', correction: { of: 'run-a', working, changes: [], others: [], left: [] } })

let served: PreparedSetView = params.get('case') === 'halted' ? correcting(false) : plain('run-a')
const stops: unknown[] = []
const pressedAt = () => correctionAsks(CO)[0]?.at ?? 0
installElectronAPI({ stopCorrection: async (...args: unknown[]) => {
  stops.push(args)
  served = { ...plain('run-b'), correction: { of: 'run-a', working: false, changes: [], others: [], left: ['途中で止めました。全部は直っていないかもしれません'] } }
  return { ok: true }
} } as never)
Object.assign(window, { server: {
  start: () => { served = correcting(true); correctionClaimed(CO, 'fix:run-a', pressedAt(), { claimed: true, version: 1, message: '' }, 'conv-fix-1'); publishConsultationStatus('tab-1', { state: 'working', line: 'メールの下書きを直しています' }, 'conv-fix-1') },
  end: (left: string[]) => { served = { ...plain('run-b'), correction: { of: 'run-a', working: false, changes: CHANGES, others: [{ title: '架空製作所の議事録' }, { title: null }], left } }; correctionEnded(CO, 'fix:run-a', pressedAt(), true) },
  break: () => { served = correcting(false); correctionEnded(CO, 'fix:run-a', pressedAt(), false) },
  givenBack: () => { served = correcting(false); correctionClaimed(CO, 'fix:run-a', pressedAt(), { claimed: false, reason: 'taken', said: 'まだ届いていません' }) },
  refuse: (said: string) => { correctionClaimed(CO, 'fix:run-a', pressedAt(), { claimed: false, reason: 'taken', said }) },
  asked: () => correctionAsks(CO).map(a => ({ of: a.of, correction: a.correction, words: a.words, state: a.state })),
  stops: () => stops,
} })

function Card() {
  const [set, setSet] = useState(served)
  const [open, setOpen] = useState(false)
  const reread = useCallback(() => setSet(served), [])
  const correction = useCorrection(CO, set, '架空製作所の直し', reread)
  const { stage } = correction
  const busy = stage.name === 'working' || stage.name === 'waiting'
  return (
    <InfoCard
      label="お礼と案件の更新" title="お礼と案件の更新" where="架空製作所" state={busy ? 'running' : stage.name === 'halted' ? 'attention' : 'ask'}
      line={correctionLine(set, stage) ?? 'AI が用意しました。確かめて送ってください'} alerts={correctionAlerts(set, correction)}
      values={maySendCorrected(stage) ? [{ label: '宛先', value: set.correction ? '佐藤様、鈴木様' : '佐藤様' }, ...(set.correction ? [] : [{ label: '金額', value: '1,500,000円' }])] : []}
      primary={maySendCorrected(stage) && !open ? <Button variant="primary">確かめて送る</Button> : undefined}
      others={<CorrectionButtons correction={correction} open={open} onOpen={() => setOpen(true)} />}
      more={maySendCorrected(stage) ? undefined : <MoreSection title="前の内容（もう送れません）">{mail('150万円')}</MoreSection>}
    >
      {open && <CorrectionField correction={correction} onClose={() => setOpen(false)} />}
      <CorrectionChanges set={set} stage={stage} />
    </InfoCard>
  )
}

createRoot(document.getElementById('root')!).render(<div className="mx-auto max-w-2xl bg-bg p-4"><Card /></div>)
