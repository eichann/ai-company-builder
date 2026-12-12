import type { ApprovalView } from '../../../../../shared/types/approvals'

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/**
 * What a 「管理する人に頼む」 request fixes (what is approved is what is shown): where it goes and every file of its
 * folder in full — SKILL.md open, the others one click away (approvals.md "Skills asked to be shared").
 */
export function SkillShareContent({ view }: { view: ApprovalView & { skill: NonNullable<ApprovalView['skill']> } }) {
  const { skill } = view
  return (
    <div className="mt-2 space-y-2" data-skill-share-content>
      <p className="text-body text-text">
        <span className="font-strong">{skill.place ?? '全社'}</span> に Skill「<span className="font-strong">{skill.name}</span>」を置き、みんなで使えるようにします。
      </p>
      {/* Every file in full: SKILL.md open, the others folded; what is placed is exactly what is here. */}
      {[...skill.files].sort((a, b) => (a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : 0)).map(f => (
        <details key={f.path} open={f.path === 'SKILL.md'} data-skill-file={f.path}>
          <summary className="flex cursor-pointer gap-2 text-small text-text-muted">
            <span className="min-w-0 break-all">{f.path}</span><span className="ml-auto shrink-0 text-text-subtle">{sizeText(f.size)}</span>
          </summary>
          {/* design-lint-allow arbitrary-value -- a long file scrolls inside the card instead of stretching it */}
          <pre className="mt-1 max-h-[320px] overflow-auto whitespace-pre-wrap rounded-control border border-[color:var(--color-border)] bg-bg p-2 text-small text-text">{f.text}</pre>
        </details>
      ))}
    </div>
  )
}
