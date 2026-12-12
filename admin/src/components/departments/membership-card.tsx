'use client'

import { useState } from 'react'
import { UsersThree } from '@phosphor-icons/react'

import { ErrorState, ListSkeleton } from '@/components/app/states'
import { DepartmentMembersDialog, MemberAbsenceDialog, membershipNote } from '@/components/departments/department-members-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { companiesApi, departmentsApi, type Department, type DepartmentMember, type DepartmentMembersView, type Member } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { useQuery } from '@/lib/use-query'

/** Who belongs to each department (所属, tasks.md); on 「部署」 (管理画面の見直し 2-4: one place). */
export function MembershipCard({
  departments,
  error,
  onRetry,
  openFor,
  onOpened,
  onChanged,
}: {
  departments: Department[] | undefined
  error: unknown
  onRetry: () => void
  /** A department whose 「所属する人を変える」 should open by itself (one just created). */
  openFor?: string | null
  onOpened?: () => void
  /** After a department's people were saved here (the page's 「所属なし」 reads again). */
  onChanged?: () => void
}) {
  const { companyId, hasCompanyFolder } = useCompany()
  const members = useQuery(`members:${companyId}`, () => companiesApi.getMembers(companyId))
  const ids = departments?.map((d) => d.id) ?? []
  const membership = useQuery(departments ? `department-members:${companyId}:${ids.join(',')}` : null, async () => {
    const views = await Promise.all(ids.map((id) => departmentsApi.getMembers(companyId, id)))
    return Object.fromEntries(ids.map((id, i) => [id, views[i]])) as Record<string, DepartmentMembersView>
  })
  const [editing, setEditing] = useState<Department | null>(null)
  const [absent, setAbsent] = useState<DepartmentMember | null>(null)
  // Right after a department is created nobody belongs yet (only owners and admins could edit there):
  // its 「所属する人を変える」 opens by itself once everything it needs has loaded.
  const requested =
    openFor && members.data && membership.data?.[openFor]?.canEdit ? (departments?.find((d) => d.id === openFor) ?? null) : null
  const shown = editing ?? requested

  const nameOf = (m: { name: string | null; email: string | null; userId: string }) => m.name || m.email || '名前未設定'

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2">
          <UsersThree size={16} />
          それぞれの部署に、だれが所属していますか？
        </CardTitle>
        <CardDescription>
{membershipNote(hasCompanyFolder)}
        </CardDescription>
      </CardHeader>
      {error && !departments ? (
        <div className="border-t px-5 py-4">
          <ErrorState error={error} onRetry={onRetry} />
        </div>
      ) : !departments || membership.loading ? (
        <div className="border-t px-5 py-4">
          <ListSkeleton rows={3} />
        </div>
      ) : membership.error && !membership.data ? (
        <div className="border-t px-5 py-4">
          <ErrorState error={membership.error} onRetry={membership.reload} />
        </div>
      ) : departments.length === 0 ? (
        <p className="border-t px-5 py-4 text-sm text-muted-foreground">部署がまだありません。</p>
      ) : (
        <ul aria-label="部署に所属する人" className="divide-y border-t">
          {departments.map((dep) => {
            const view = membership.data?.[dep.id]
            const people = view?.members ?? []
            return (
              <li key={dep.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{dep.name}</p>
                  {people.length === 0 || !view?.canEdit ? (
                    <p className="text-sm text-muted-foreground">
                      {people.length === 0 ? 'まだだれも所属していません' : people.map(nameOf).join('、')}
                    </p>
                  ) : (
                    <ul aria-label={`${dep.name}に所属する人`} className="mt-1 space-y-1">
                      {people.map((p) => (
                        <li key={p.userId} className="flex items-center gap-2 text-sm">
                          <span className="min-w-0 truncate text-muted-foreground">{nameOf(p)}</span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            aria-label={`${nameOf(p)}さんの不在・代わりの人`}
                            onClick={() => setAbsent(p)}
                            disabled={!members.data}
                          >
                            不在・代わりの人
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {view?.canEdit && (
                  <Button variant="outline" size="sm" onClick={() => setEditing(dep)} disabled={!members.data}>
                    所属する人を変える
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <DepartmentMembersDialog
        open={shown !== null}
        onOpenChange={(o) => {
          if (o) return
          setEditing(null)
          if (openFor) onOpened?.()
        }}
        companyId={companyId}
        department={shown}
        current={shown ? (membership.data?.[shown.id]?.members ?? []).map((m) => m.userId) : []}
        members={(members.data ?? []) as Member[]}
        onSaved={(view) => {
          const id = shown?.id
          if (id) membership.setData((prev) => ({ ...(prev ?? {}), [id]: view }))
          onChanged?.()
        }}
      />
      <MemberAbsenceDialog
        open={absent !== null}
        onOpenChange={(o) => !o && setAbsent(null)}
        companyId={companyId}
        member={absent}
        members={(members.data ?? []) as Member[]}
      />
    </Card>
  )
}
