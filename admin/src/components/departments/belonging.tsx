'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Check } from '@phosphor-icons/react'

import { OutdatedClientsDialog, useOutdatedClients } from '@/components/permissions/outdated-clients-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { departmentsApi, homeApi, type Department, type DepartmentAddHeldBack, type DepartmentMembershipsView, type Member } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { useQuery, type QueryResult } from '@/lib/use-query'
import { cn } from '@/lib/utils'

/**
 * 所属 (which departments a member belongs to), seen and changed per member (design 「左レールと記録のオンオフ」 4-3):
 * without the app's department bar, 所属 is the one clue to whose department Skills and AI instructions reach a member,
 * so the admin sees who has none and can put them in at once — on the home, the departments page and the members table.
 * Who belongs is still each department's list (`PUT /departments/:id/members`); nothing here stores anything else.
 */

/** Every member's departments, one request (`GET /department-memberships`); `withoutDepartment` is the owner's / admin's. */
export function useMemberships(companyId: string, enabled = true) {
  return useQuery(enabled ? `department-memberships:${companyId}` : null, () => departmentsApi.memberships(companyId))
}

/** What putting someone in a department changes, said where it is done. */
export const BELONGING_EFFECT =
  'その部署の Skill と AI への指示が届くようになり、部署あてに届いた連絡の受け持ちにもなります。新しく作った部署では、そのフォルダを編集できるようになります。'

export const WITHOUT_DEPARTMENT_TITLE = '部署に所属していない人がいます'
export const WITHOUT_DEPARTMENT_HELP =
  'このままでは、部署の Skill や AI への指示が届きません。部署の仕事をする人は部署に入れてください。入れなくてよい人は「このままでよい」を押すと、次から知らせません。'

export interface PersonRef {
  userId: string
  name: string | null
  email: string | null
}

const nameOf = (p: PersonRef) => p.name || p.email || '名前未設定'

/** Why a manager cannot put someone in a department (the server's `mayChange[].why`; it refuses the same with 403). */
export const ADD_HELD_BACK_WORDS: Record<DepartmentAddHeldBack, string> = {
  READERS_OWNER_ONLY: 'この部署の人は見られる人を決めた場所を見られるため、人を足せるのはオーナーと管理者だけです。',
  KEY_USERS_OWNER_ONLY: 'この部署の人は会社の API キーを使えるため、人を足せるのはオーナーと管理者だけです。',
}
const NOT_YOURS = '管理役をしている部署だけ変えられます。'

/** A member's departments as small chips, or 「所属なし」. */
export function BelongingChips({ departments }: { departments: Department[] }) {
  if (departments.length === 0) return <Badge variant="warning">所属なし</Badge>
  return (
    <span className="flex flex-wrap gap-1">
      {departments.map((d) => (
        <span key={d.id} className="inline-flex items-center gap-1.5 rounded-small border px-1.5 py-0.5 text-small">
          <span className="size-2 rounded-full" style={{ backgroundColor: d.color }} aria-hidden="true" />
          {d.name}
        </span>
      ))}
    </span>
  )
}

/** One row per member without a department: 「部署に入れる」 and 「このままでよい」. */
export function WithoutDepartmentRows({
  people,
  onPut,
  onKeep,
  rowClassName,
}: {
  people: PersonRef[]
  onPut: (person: PersonRef) => void
  onKeep: (person: PersonRef) => Promise<void>
  rowClassName?: string
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const keep = async (p: PersonRef) => {
    setBusy(p.userId)
    try {
      await onKeep(p)
      toast.success(`${nameOf(p)}さんは所属なしのままにします`)
    } catch (err) {
      toast.error('保存できませんでした', { description: describeError(err) })
    } finally {
      setBusy(null)
    }
  }
  return (
    <>
      {people.map((p) => (
        <li key={p.userId} className={cn('flex flex-wrap items-center gap-2', rowClassName)}>
          <span className="min-w-0 flex-1 truncate font-medium">{nameOf(p)}</span>
          <Button size="sm" variant="outline" onClick={() => onPut(p)} disabled={busy !== null}>
            部署に入れる
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void keep(p)} disabled={busy !== null}>
            このままでよい
          </Button>
        </li>
      ))}
    </>
  )
}

/** 「○○さんの所属」: pick the departments; saved per department that changed (each department's own list). */
export function BelongingDialog({
  companyId,
  person,
  departments,
  current,
  mayChange,
  onOpenChange,
  onSaved,
}: {
  companyId: string
  /** null = closed. */
  person: PersonRef | null
  departments: Department[]
  /** The departments the person belongs to now. */
  current: string[]
  /** The server's `mayChange` (which departments the viewer may change, and add to); absent = all (an older server). */
  mayChange?: DepartmentMembershipsView['mayChange']
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  return (
    <Dialog open={person !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        {person && (
          <BelongingForm
            key={person.userId}
            companyId={companyId}
            person={person}
            departments={departments}
            current={current}
            mayChange={mayChange}
            onCancel={() => onOpenChange(false)}
            onSaved={() => {
              onSaved()
              onOpenChange(false)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** 409 OUTDATED_CLIENTS: taking someone out of a department where only its people edit. */
const OUTDATED_MESSAGE =
  '次のメンバーは古いアプリを使っています。所属から外すと、その部署のフォルダに変更を送れなくなり、同期が止まってしまいます。先にアプリを更新してもらってください。'

function BelongingForm({
  companyId,
  person,
  departments,
  current,
  mayChange,
  onCancel,
  onSaved,
}: {
  companyId: string
  person: PersonRef
  departments: Department[]
  current: string[]
  mayChange?: DepartmentMembershipsView['mayChange']
  onCancel: () => void
  onSaved: () => void
}) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(current))
  const [busy, setBusy] = useState(false)
  const { catchOutdated, dialogProps: outdatedDialog } = useOutdatedClients()
  // Why a department cannot be changed here, or null: not the viewer's to change, or (for a person not in it yet)
  // adding held back by the server's rule. Taking someone out stays possible where it is theirs.
  const lockedWhy = (id: string): string | null => {
    if (!mayChange) return null
    const mine = mayChange.find((m) => m.departmentId === id)
    if (!mine) return NOT_YOURS
    if (!mine.add && !current.includes(id)) return mine.why ? ADD_HELD_BACK_WORDS[mine.why] : 'この部署には人を足せません。'
    return null
  }
  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const save = async (force = false) => {
    setBusy(true)
    try {
      // Only what was changed in this dialog, applied by the server to each department as it is then (one
      // transaction): a department merely shown here is never written back as it was when the dialog opened.
      const add = departments.filter((d) => chosen.has(d.id) && !current.includes(d.id)).map((d) => d.id)
      const remove = departments.filter((d) => !chosen.has(d.id) && current.includes(d.id)).map((d) => d.id)
      if (add.length > 0 || remove.length > 0) await departmentsApi.setBelonging(companyId, person.userId, { add, remove }, { force })
      toast.success(`${nameOf(person)}さんの所属を変えました`)
      onSaved()
    } catch (err) {
      if (!force && catchOutdated(err, () => save(true))) return
      toast.error('所属を変えられませんでした', { description: describeError(err) })
      if (force) throw err
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{nameOf(person)}さんの所属</DialogTitle>
        <DialogDescription>1人が複数の部署に所属できます。</DialogDescription>
      </DialogHeader>
      {departments.length === 0 ? (
        <p className="text-body text-muted-foreground">部署がまだありません。</p>
      ) : (
        <ul aria-label="所属する部署" className="max-h-72 space-y-2 overflow-y-auto">
          {departments.map((d) => {
            const on = chosen.has(d.id)
            const why = lockedWhy(d.id)
            const whyId = `belonging-why-${d.id}`
            return (
              <li key={d.id}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={why !== null}
                  aria-describedby={why ? whyId : undefined}
                  onClick={() => toggle(d.id)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-control border px-3 py-2 text-left text-body outline-none focus-visible:ring-focus focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-disabled',
                    on && 'border-selected-border bg-selected-bg'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn('flex size-4 items-center justify-center rounded-small border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}
                  >
                    {on && <Check size={12} weight="bold" />}
                  </span>
                  <span className="size-2 rounded-full" style={{ backgroundColor: d.color }} aria-hidden="true" />
                  {d.name}
                </button>
                {why && (
                  <p id={whyId} className="mt-1 px-3 text-small text-muted-foreground">
                    {why}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <Callout variant="info" title="部署に入れると変わること">
        {BELONGING_EFFECT}
      </Callout>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          キャンセル
        </Button>
        <Button type="button" onClick={() => void save().catch(() => {})} disabled={busy || departments.length === 0}>
          {busy ? '保存しています…' : '保存'}
        </Button>
      </DialogFooter>
      <OutdatedClientsDialog {...outdatedDialog} description={OUTDATED_MESSAGE} />
    </>
  )
}

/**
 * The departments page's notice (owner / admin): who belongs to no department, each with 「部署に入れる」 and
 * 「このままでよい」. Nothing while everyone belongs somewhere (or was marked), or before the answer arrives.
 */
export function WithoutDepartmentCallout({
  companyId,
  departments,
  members,
  memberships,
  onChanged,
}: {
  companyId: string
  departments: Department[]
  members: Member[]
  memberships: QueryResult<DepartmentMembershipsView>
  /** After someone was put in a department here (the page's own lists read again). */
  onChanged: () => void
}) {
  const [putting, setPutting] = useState<PersonRef | null>(null)
  const byId = new Map(members.map((m) => [m.userId, m]))
  const people: PersonRef[] = (memberships.data?.withoutDepartment ?? []).map((userId) => ({
    userId,
    name: byId.get(userId)?.name ?? null,
    email: byId.get(userId)?.email ?? null,
  }))
  if (people.length === 0) return null
  return (
    <>
      <Callout variant="warning" className="mb-6" title={`${WITHOUT_DEPARTMENT_TITLE}（${people.length}人）`}>
        <p>{WITHOUT_DEPARTMENT_HELP}</p>
        <ul aria-label="部署に所属していない人" className="mt-2 space-y-1">
          <WithoutDepartmentRows
            people={people}
            onPut={setPutting}
            onKeep={async (p) => {
              await homeApi.keepWithoutDepartment(companyId, p.userId)
              memberships.reload()
            }}
          />
        </ul>
      </Callout>
      <BelongingDialog
        companyId={companyId}
        person={putting}
        departments={departments}
        current={[]}
        onOpenChange={(o) => !o && setPutting(null)}
        onSaved={() => {
          memberships.reload()
          onChanged()
        }}
      />
    </>
  )
}
