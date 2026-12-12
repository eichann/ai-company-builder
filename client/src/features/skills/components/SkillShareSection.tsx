import { useState } from 'react'
import { CloudArrowUp, EyeSlash, PaperPlaneTilt, Warning } from '@phosphor-icons/react'
import type { Skill } from '../model'
import { askManagerForSkill, type SkillAskActions } from '../api'
import { useSkillAsk } from '../hooks/useSkillAsk'
import { skillAskStateText } from '../../../../shared/skill-asks'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX } from '../../../shared/ui/stateStyles'

/** Who checks a Skill asked for at this place (owner decision 2026-12-12). */
const checkerOf = (place: string | null) => (place === null ? '管理者' : `${place}の管理役`)

/**
 * A private Skill of a company with the shared folder (共有: 「自分だけ」). Someone who may share it here gets
 * ［みんなで使えるようにする］ (the next sync shares it); anyone else ［管理する人に頼む］ — the place's checker gets it
 * in 決めること and places it (approvals.md "Skills asked to be shared").
 */
export function SkillShareSection({ skill, rootPath, onPublish, onRefused, actions }: {
  skill: Skill & { skillPath: string }
  rootPath: string
  onPublish: (skill: Skill) => Promise<string | null>
  onRefused: (sentence: string | null) => void
  actions?: SkillAskActions
}) {
  const { state, reload } = useSkillAsk(rootPath, skill.skillPath, actions)
  const [confirming, setConfirming] = useState<'publish' | 'ask' | null>(null)
  const [busy, setBusy] = useState(false)

  const ask = async () => {
    setBusy(true)
    try {
      const r = await (actions ? askManagerForSkill(rootPath, skill.skillPath, actions) : askManagerForSkill(rootPath, skill.skillPath))
      onRefused(r.success ? null : r.error)
      reload()
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }

  const known = state?.success ? state : null
  const asked = known?.ask ?? null
  // Asking again makes sense unless a request of this very content waits or was approved.
  const offerAsk = known && !known.mayShare && !(asked && ((asked.state === 'pending' && !known.changedSince) || asked.state === 'approved'))
  const askLabel = asked && asked.state !== 'withdrawn' ? '頼み直す' : '管理する人に頼む'
  return (
    <div className="p-3 rounded-card border border-[color:var(--color-border)] bg-surface-sunken" data-skill-share>
      <div className="flex items-center gap-2 mb-2">
        <EyeSlash size={16} className="text-text-muted" aria-hidden />
        <span className="text-body font-strong text-text">自分だけ</span>
        <span className="text-small text-text-muted">— この PC のあなただけが使えます</span>
      </div>
      {!state && <p className="text-small text-text-muted">確かめています…</p>}
      {state && !state.success && <p role="alert" className="text-small text-text-muted">{state.error}</p>}
      {asked && <p role="status" className={`mb-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[asked.state === 'sent_back' || known?.changedSince ? 'warn' : asked.state === 'approved' ? 'ok' : 'awaiting']}`}>
        {skillAskStateText(asked, known?.changedSince ?? false)}
      </p>}
      {known?.mayShare && confirming !== 'publish' && (
        <Button variant="primary" className="w-full" onClick={() => setConfirming('publish')}>
          <CloudArrowUp size={14} aria-hidden />みんなで使えるようにする
        </Button>
      )}
      {offerAsk && confirming !== 'ask' && (
        <Button variant="primary" className="w-full" disabled={busy || !!known.askRefusal} aria-describedby={known.askRefusal ? 'skill-ask-refusal' : undefined} onClick={() => setConfirming('ask')}>
          <PaperPlaneTilt size={14} aria-hidden />{askLabel}
        </Button>
      )}
      {/* Why it cannot be asked about as it is: the approver must read every file in full (approvals.md). */}
      {offerAsk && known.askRefusal && <p id="skill-ask-refusal" className="mt-2 text-small text-text-muted" data-skill-ask-refusal>{known.askRefusal}</p>}
      {confirming && known && (
        <div className="space-y-2">
          <div className={`flex items-start gap-2 p-2 rounded-control border text-small ${STATE_BOX.info}`}>
            <Warning size={14} className="flex-shrink-0 mt-0.5" aria-hidden />
            <span>{confirming === 'publish'
              ? '次の同期で、この場所を見られる全員が使えるようになります。みんなで使うようにしたあとは、自分だけには戻せません。'
              : `この Skill の中身を${checkerOf(known.place)}に送って確かめてもらいます。承認されると、確かめた人がみんなで使えるようにします。頼んだあとで直したときは、頼み直してください。`}</span>
          </div>
          <div className="flex gap-2">
            <Button variant="primary" className="flex-1" disabled={busy} onClick={() => {
              if (confirming === 'ask') void ask()
              else { void onPublish(skill).then(onRefused); setConfirming(null) }
            }}>{confirming === 'publish' ? 'みんなで使えるようにする' : busy ? '送っています…' : '頼む'}</Button>
            <Button className="flex-1" disabled={busy} onClick={() => setConfirming(null)}>やめる</Button>
          </div>
        </div>
      )}
    </div>
  )
}
