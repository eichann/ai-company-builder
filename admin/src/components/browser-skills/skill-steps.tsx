'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  SKILL_STEPS_AT_APPROVAL_TITLE, SKILL_STEPS_LOAD_FAILED, SKILL_STEPS_NOT_KEPT, SKILL_STEPS_NOW_TITLE, SKILL_STEPS_SUMMARY,
  SKILL_STEPS_TOO_LARGE, SKILL_STEPS_UNREADABLE, stepsEditedWords,
} from '@/lib/agent-browser-skills'
import { browserSkillsApi, type BrowserSkillStepsView } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

type StepFiles = BrowserSkillStepsView['now']

function Files({ files, label }: { files: StepFiles; label: string }) {
  if (files === null) return <p className="text-small text-muted-foreground">{SKILL_STEPS_UNREADABLE}</p>
  return (
    <div aria-label={label} className="space-y-2">
      {files.map((f) => (
        <div key={f.name}>
          <p className="font-mono text-small text-muted-foreground">{f.name}</p>
          {f.text === null
            ? <p className="text-small text-muted-foreground">{SKILL_STEPS_TOO_LARGE}</p>
            : <pre className="whitespace-pre-wrap break-words text-small">{f.text}</pre>}
        </div>
      ))}
    </div>
  )
}

/** Read only once opened: the steps now, who changed them when, and (beside them) the steps the approval saw. */
function StepsBody({ companyId, skill, version }: { companyId: string; skill: string; version: string }) {
  // Read again whenever the row's version moves (an approval, a revoke, new files found by the list's reload).
  const steps = useQuery(`browser-skill-steps:${companyId}:${skill}:${version}`, () => browserSkillsApi.steps(companyId, skill))
  if (steps.loading) return <p className="mt-2 text-small text-muted-foreground">読み込んでいます…</p>
  if (!steps.data) {
    return (
      <p className="mt-2 text-small text-danger-text">
        {SKILL_STEPS_LOAD_FAILED}
        <Button size="sm" variant="outline" className="ml-2" onClick={steps.reload}>もう一度読む</Button>
      </p>
    )
  }
  const s = steps.data
  return (
    <div className="mt-2 grid gap-4 md:grid-cols-2">
      <div className="space-y-1">
        <p className="text-small font-semibold">{SKILL_STEPS_NOW_TITLE}</p>
        <p className="text-small text-muted-foreground" data-edited>{stepsEditedWords(s.editedBy, s.editedAt ? formatDateTime(s.editedAt) : null)}</p>
        <Files files={s.now} label={SKILL_STEPS_NOW_TITLE} />
      </div>
      {s.atApproval && (
        <div className="space-y-1">
          <p className="text-small font-semibold">{SKILL_STEPS_AT_APPROVAL_TITLE}</p>
          <p className="text-small text-muted-foreground">{`${formatDateTime(s.atApproval.approvedAt)}・${s.atApproval.approvedByName ?? '（いまはメンバーでない人）'}`}</p>
          {s.atApproval.steps === null
            ? <p className="text-small text-muted-foreground" data-not-kept>{SKILL_STEPS_NOT_KEPT}</p>
            : <Files files={s.atApproval.steps} label={SKILL_STEPS_AT_APPROVAL_TITLE} />}
        </div>
      )}
    </div>
  )
}

/** 「Skill の承認」's steps of one Skill (owner / admin): folded, read from the server when opened. */
/** `version`: what the row shows of the folder and its approval; the panel reads again when it moves (Codex review). */
export function SkillSteps({ companyId, skill, version }: { companyId: string; skill: string; version: string }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="rounded-control border px-4 py-3 text-body" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer">{SKILL_STEPS_SUMMARY}</summary>
      {open && <StepsBody companyId={companyId} skill={skill} version={version} />}
    </details>
  )
}
