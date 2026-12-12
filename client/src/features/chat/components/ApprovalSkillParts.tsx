import type { ApprovalView } from '../../../../../shared/types/approvals'

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/**
 * What a 「管理する人に頼む」 request fixes, always open (what is approved is what is shown): where it goes, its
 * SKILL.md as written and every file of its folder (approvals.md "Skills asked to be shared").
 */
export function SkillShareContent({ view }: { view: ApprovalView & { skill: NonNullable<ApprovalView['skill']> } }) {
  const { skill } = view
  return (
    <div className="mt-2 space-y-2" data-skill-share-content>
      <p className="text-body text-text">
        <span className="font-strong">{skill.place ?? '全社'}</span> に Skill「<span className="font-strong">{skill.name}</span>」を置き、みんなで使えるようにします。
      </p>
      <div>
        <div className="text-small text-text-muted">SKILL.md</div>
        {/* design-lint-allow arbitrary-value -- a long SKILL.md scrolls inside the card instead of stretching it */}
        <pre className="mt-1 max-h-[320px] overflow-auto whitespace-pre-wrap rounded-control border border-[color:var(--color-border)] bg-bg p-2 text-small text-text">{skill.skillMd}</pre>
        {skill.skillMdCut && <p className="mt-1 text-caption font-normal text-text-subtle">長いため、最初の部分だけを表示しています。</p>}
      </div>
      <div>
        <div className="text-small text-text-muted">同じフォルダのファイル（{skill.files.length} 個）</div>
        <ul className="mt-1 space-y-0.5 text-small text-text">
          {skill.files.map(f => <li key={f.path} className="flex gap-2"><span className="min-w-0 break-all">{f.path}</span><span className="ml-auto shrink-0 text-text-subtle">{sizeText(f.size)}</span></li>)}
        </ul>
      </div>
    </div>
  )
}
