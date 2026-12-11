'use client'

// 「見られる人」 of a business's records (plugins.md "Who sees its records", owner decision 2026-12-11): the whole
// company, or departments, 見える人のまとまり and people mixed. Until someone chooses, everyone sees them, and the page
// says so. A choice that lets more people see is confirmed with how many people and records (the server's preview).
// The server decides every rule; who the choice leaves out because of their folder is said here in words.
import { useState } from 'react'
import { toast } from 'sonner'

import { RadioCard } from '@/components/app/radio-card'
import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { ErrorState, ListSkeleton } from '@/components/app/states'
import { GroupsHint, ReaderPicker, readerLabel, type ReaderLookups } from '@/components/permissions/reader-picker'
import { SettingsCard } from '@/components/plugins/detail-shell'
import { explain } from '@/components/plugins/plugin-parts'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { ApiError, companiesApi, departmentsApi, groupsApi, pluginsApi, type PluginAudiencePreview, type PluginAudienceSubject, type PluginAudienceView, type PluginListItem } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { readerKey, sameReaders, type Reader, type ReadersDraft } from '@/lib/place-readers'
import { useQuery } from '@/lib/use-query'

/** A business that keeps records of its own, in any version: the ones an earlier version made stay after a change of version. */
const keepsRecords = (business: PluginListItem) => business.versions.some((v) => v.types.length > 0)

/** The key its choice is read under (null: nothing to choose yet). */
export const audienceKey = (companyId: string, business: PluginListItem) =>
  business.install && keepsRecords(business) ? `plugin-audience:${companyId}:${business.id}` : null

export const subjectsOf = (draft: ReadersDraft): PluginAudienceSubject[] =>
  draft.mode === 'everyone' ? [{ type: 'everyone', id: '' }] : draft.readers.map((r) => ({ type: r.subjectType, id: r.subjectId }))

/** The choice the server holds, as the fields show it; nothing chosen is the whole company (what is so now). */
export function draftOf(view: Pick<PluginAudienceView, 'chosen' | 'subjects'>): ReadersDraft {
  if (!view.chosen || view.subjects.some((s) => s.type === 'everyone')) return { mode: 'everyone', readers: [] }
  return { mode: 'chosen', readers: view.subjects.flatMap((s): Reader[] => (s.type === 'everyone' ? [] : [{ subjectType: s.type, subjectId: s.id }])) }
}

/** What the choice needs to be made: the lists it is chosen from. */
export function useReaderLookups(enabled: boolean) {
  const { companyId } = useCompany()
  const members = useQuery(enabled ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))
  const departments = useQuery(enabled ? `departments:${companyId}` : null, () => departmentsApi.list(companyId))
  const groups = useQuery(enabled ? `groups:${companyId}` : null, () => groupsApi.list(companyId))
  const lookups: ReaderLookups | null = members.data && departments.data && groups.data
    ? { members: members.data, departments: departments.data, groups: groups.data.groups } : null
  const failed = [members, departments, groups].find((q) => q.error && !q.data)
  return { lookups, error: failed?.error, reload: () => { members.reload(); departments.reload(); groups.reload() } }
}

/** 全社 / 選んだ人だけ. `draft` null: not chosen yet (a business being started: nothing is preselected). */
export function AudienceFields({ draft, lookups, onChange }: { draft: ReadersDraft | null; lookups: ReaderLookups; onChange: (draft: ReadersDraft) => void }) {
  const { companyId } = useCompany()
  const readers = draft?.readers ?? []
  // A department nobody belongs to chooses nobody: said before it is saved.
  const departmentIds = draft?.mode === 'chosen' ? readers.filter((r) => r.subjectType === 'department').map((r) => r.subjectId).sort() : []
  const belonging = useQuery(departmentIds.length > 0 ? `department-members:${companyId}:${departmentIds.join(',')}` : null,
    () => Promise.all(departmentIds.map(async (id) => ({ id, count: (await departmentsApi.getMembers(companyId, id)).members.length }))))
  const empty = draft?.mode !== 'chosen' ? [] : [
    ...(belonging.data ?? []).filter((d) => d.count === 0).map((d): Reader => ({ subjectType: 'department', subjectId: d.id })),
    ...readers.filter((r) => r.subjectType === 'group' && lookups.groups.find((g) => g.id === r.subjectId)?.memberIds.length === 0),
  ]
  const toggle = (r: Reader) => onChange({
    mode: 'chosen',
    readers: readers.some((x) => readerKey(x) === readerKey(r)) ? readers.filter((x) => readerKey(x) !== readerKey(r)) : [...readers, r],
  })
  return (
    <div className="space-y-4 px-5 py-4">
      <div role="radiogroup" aria-label="見られる人" className="grid gap-2 sm:grid-cols-2">
        <RadioCard checked={draft?.mode === 'everyone'} onSelect={() => onChange({ mode: 'everyone', readers })}
          label="全社" help="この会社のみんなが見られます（置いてあるフォルダを見られない人は除きます）" />
        <RadioCard checked={draft?.mode === 'chosen'} onSelect={() => onChange({ mode: 'chosen', readers })}
          label="選んだ人だけ" help="選んだ部署・まとまり・人だけが見られます" />
      </div>
      {draft?.mode === 'chosen' && (
        <div className="space-y-2">
          <ReaderPicker lookups={lookups} chosen={readers} onToggle={toggle} />
          <p className="text-small text-muted-foreground" aria-live="polite">
            {readers.length === 0 ? '1つ以上選んでください。' : `選んでいる人：${readers.map((r) => readerLabel(r, lookups)).join('、')}`}
          </p>
          {empty.map((r) => (
            <p key={readerKey(r)} role="status" className="text-small text-warning-text">
              「{readerLabel(r, lookups)}」には、まだだれもいません。
            </p>
          ))}
          <GroupsHint companyId={companyId} />
        </div>
      )}
      <p className="text-small text-muted-foreground">オーナーと管理者は、選ばなくても見られます。</p>
    </div>
  )
}

/** Whether a choice can be saved: the whole company, or at least one chosen. */
export const isChosen = (draft: ReadersDraft | null): draft is ReadersDraft => draft !== null && (draft.mode === 'everyone' || draft.readers.length > 0)

const nameFold = (names: string[]) => (names.length > 5 ? `${names.slice(0, 5).join('、')} ほか${names.length - 5}人` : names.join('、'))

export function AudienceSection({ business, nameOf, onChanged }: {
  business: PluginListItem
  nameOf: (id: string) => string
  /** The choice was saved (the page's history reads again). */
  onChanged: () => void
}) {
  const { companyId } = useCompany()
  const audience = useQuery(audienceKey(companyId, business), () => pluginsApi.audience(companyId, business.id))
  const { lookups, error, reload } = useReaderLookups(true)
  // A re-read that failed is not shown as the choice in force.
  const failed = audience.error ?? error
  if (failed) return <ErrorState error={failed} onRetry={() => { audience.reload(); reload() }} />
  if (!audience.data || !lookups) return <ListSkeleton rows={3} />
  return (
    <AudienceCard key={audience.data.revision} pluginId={business.id} view={audience.data} lookups={lookups} nameOf={nameOf}
      onSaved={(next) => { audience.setData(() => next); onChanged() }} onStale={audience.reload} />
  )
}

function AudienceCard({ pluginId, view, lookups, nameOf, onSaved, onStale }: {
  pluginId: string
  view: PluginAudienceView
  lookups: ReaderLookups
  nameOf: (id: string) => string
  onSaved: (view: PluginAudienceView) => void
  onStale: () => void
}) {
  const { companyId } = useCompany()
  const saved = draftOf(view)
  // Someone or something it named that is gone is not sent again (the server refuses it).
  const known = (r: Reader) => (r.subjectType === 'user' ? lookups.members.some((m) => m.userId === r.subjectId)
    : r.subjectType === 'department' ? lookups.departments.some((d) => d.id === r.subjectId) : lookups.groups.some((g) => g.id === r.subjectId))
  const [draft, setDraft] = useState<ReadersDraft>(() => ({ ...saved, readers: saved.readers.filter(known) }))
  const [busy, setBusy] = useState(false)
  // What was previewed is what is saved: the fields may change meanwhile.
  const [widening, setWidening] = useState<{ subjects: PluginAudienceSubject[]; preview: PluginAudiencePreview } | null>(null)
  // Nothing chosen yet: 「全社」 can be saved as it is (a choice made on purpose).
  const dirty = !view.chosen || !sameReaders(draft, saved)

  const refused = (err: unknown) => {
    toast.error('見られる人を保存できませんでした', { description: explain(err) })
    if (err instanceof ApiError && err.code === 'PLUGIN_AUDIENCE_CHANGED') onStale()
  }
  const save = async (subjects: PluginAudienceSubject[]) => {
    const next = await pluginsApi.saveAudience(companyId, pluginId, subjects, view.revision)
    toast.success('見られる人を保存しました')
    onSaved(next)
  }
  const ask = async () => {
    const subjects = subjectsOf(draft)
    setBusy(true)
    try {
      const preview = await pluginsApi.previewAudience(companyId, pluginId, subjects)
      if (preview.gained.userIds.length > 0) setWidening({ subjects, preview })
      else await save(subjects)
    } catch (err) {
      refused(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SettingsCard title="見られる人" description="この業務の記録と、そこから作られたもの（承認のお願い・決めたことなど）を見られる人です。選ばれていない人には、検索や AI でも見つかりません。"
        footer={<>
          <span className="text-small text-muted-foreground">この業務の記録：{view.records}件</span>
          <Button size="sm" disabled={busy || !dirty || !isChosen(draft)} onClick={() => void ask()}>{busy ? '保存しています…' : '保存'}</Button>
        </>}>
        <div className="space-y-2 px-5 py-4" data-audience={view.chosen ? 'chosen' : 'not-chosen'}>
          {!view.chosen ? (
            <Callout variant="warning" role="status">まだ選んでいません。いまは全社に見えています。</Callout>
          ) : (
            <p className="text-body">
              <span className="font-medium">いま見られる人：</span>
              {saved.mode === 'everyone' ? '全社' : saved.readers.length === 0 ? 'オーナーと管理者だけ（選んだ相手が、すべてなくなりました）'
                : saved.readers.map((r) => readerLabel(r, lookups)).join('、')}
            </p>
          )}
          {view.cannotReadFolder.length > 0 && <CannotRead people={view.cannotReadFolder} nameOf={nameOf} />}
        </div>
        <AudienceFields draft={draft} lookups={lookups} onChange={setDraft} />
      </SettingsCard>
      <ConfirmDialog
        open={widening !== null}
        onOpenChange={(open) => { if (!open) setWidening(null) }}
        title="見られる人を広げますか？"
        description={widening && <>
          <p>新しく{widening.preview.gained.userIds.length}人が、{widening.preview.gained.records}件を見られるようになります。</p>
          <p>{nameFold(widening.preview.gained.userIds.map(nameOf))}</p>
          {widening.preview.cannotReadFolder.length > 0 && <CannotRead people={widening.preview.cannotReadFolder} nameOf={nameOf} />}
        </>}
        confirmLabel="広げる"
        destructive={false}
        onConfirm={async () => {
          try {
            if (widening) await save(widening.subjects)
          } catch (err) {
            refused(err)
            // Someone else's choice: the dialog's counts no longer hold.
            if (!(err instanceof ApiError && err.code === 'PLUGIN_AUDIENCE_CHANGED')) throw err
          }
        }}
      />
    </>
  )
}

function CannotRead({ people, nameOf }: { people: PluginAudienceView['cannotReadFolder']; nameOf: (id: string) => string }) {
  return (
    <Callout variant="warning" role="status">
      <ul className="space-y-1">
        {people.map((p) => {
          const folders = p.folders.map((f) => `「${f}」`).join('')
          return <li key={p.userId}>{nameOf(p.userId)}さんは、{folders}を見られないため、そこにある記録も見られません。</li>
        })}
      </ul>
    </Callout>
  )
}
