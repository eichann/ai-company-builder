'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Lightning } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { Badge } from '@/components/ui/badge'
import { Callout } from '@/components/ui/callout'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { skillShelfApi, type ShelfItemView, type ShelfKind, type ShelfVersionsView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'
import { ShelfRequests } from './shelf-requests'
import { BusinessStepSkills } from './business-step-skills'
import { SkillEditorsCard } from '@/components/folders/skill-editors-card'
import { OwnersOnly } from '@/components/plugins/plugin-parts'
import { companiesApi, departmentsApi } from '@/lib/api'

/** What the page says at the top (plain words: no Git words). */
export const SHELF_INTRO =
  '会社のみんなの AI が使う Skill と、AI への指示です。新しく出す・中身を変えるのはアプリから行います。ここでは、いま配っている版の確認、前の版に戻すこと、配るのをやめることができます。'

/** Shown in a company that uses the shared company folder. */
export const SHELF_WITH_FOLDER_NOTE =
  'この会社では、Skill と AI への指示は全社フォルダ（.claude/skills）で共有し、同期で全員に配ります。作る・直すのはアプリの Skill タブからです。'

/** The page's name (管理画面の整理 段5, owner decision D1): the app's Skill tab says the same. */
export const SKILL_TITLE = 'Skill'

const KIND_SECTIONS: Array<{ kind: ShelfKind; title: string; empty: string }> = [
  { kind: 'skill', title: 'Skill', empty: 'まだ Skill はありません。' },
  { kind: 'instructions', title: 'AI への指示', empty: 'まだ AI への指示はありません。' },
  { kind: 'rule', title: 'AI への決まり', empty: 'まだ AI への決まりはありません。' },
]

/** The first characters of a version, as people compare them. */
export const shortVersion = (version: string) => version.slice(0, 8)

const placeLabel = (item: ShelfItemView) => (item.department ? item.department.name : '会社全体')
const itemLabel = (item: ShelfItemView) => (item.kind === 'instructions' ? `${placeLabel(item)}の指示` : item.name)
const personLabel = (p: { id: string; name: string | null }) => p.name || 'もういない人'

export function SkillShelfPage() {
  const { companyId, hasCompanyFolder, isAdmin } = useCompany()
  const shelf = useQuery(hasCompanyFolder ? null : `skill-shelf:${companyId}`, () => skillShelfApi.list(companyId))
  const [viewing, setViewing] = useState<ShelfItemView | null>(null)
  const [stopping, setStopping] = useState<ShelfItemView | null>(null)
  const [removing, setRemoving] = useState<ShelfItemView | null>(null)

  if (hasCompanyFolder) {
    // Its Skills are files of the company folder; until the console reads them (design D6), owners and admins decide here
    // who may change them and see which business steps use one. Anyone else has nothing here.
    if (!isAdmin) return <OwnersOnly title={SKILL_TITLE} />
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <PageHeader title={SKILL_TITLE} />
        <Callout variant="info">{SHELF_WITH_FOLDER_NOTE}</Callout>
        <AdminSkillSections />
      </div>
    )
  }

  const items = shelf.data?.items ?? []
  const replace = (item: ShelfItemView) =>
    shelf.setData((prev) => ({ items: (prev?.items ?? []).map((x) => (x.id === item.id ? item : x)) }))

  return (
    <div className="mx-auto w-full max-w-4xl">
      <PageHeader title={SKILL_TITLE} description={SHELF_INTRO} />
      <ShelfRequests companyId={companyId} onPublished={shelf.reload} />
      {shelf.error && !shelf.data ? (
        <ErrorState error={shelf.error} onRetry={shelf.reload} />
      ) : shelf.loading || !shelf.data ? (
        <ListSkeleton rows={3} />
      ) : items.length === 0 ? (
        <EmptyState icon={Lightning} title="まだ何もありません" description="アプリから Skill や AI への指示を会社に出すと、ここに出ます。" />
      ) : (
        <div className="space-y-6">
          {KIND_SECTIONS.map(({ kind, title, empty }) => {
            const list = items.filter((i) => i.kind === kind)
            return (
              <section key={kind} aria-label={title} className="space-y-2">
                <h2 className="text-sm font-semibold text-muted-foreground">{title}</h2>
                {list.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{empty}</p>
                ) : (
                  <Card className="p-0">
                    <ul aria-label={title} className="divide-y">
                      {list.map((item) => (
                        <li key={item.id} className="flex flex-wrap items-start gap-3 px-5 py-4">
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="flex flex-wrap items-center gap-2 font-medium">
                              {itemLabel(item)}
                              <Badge variant="outline">{placeLabel(item)}</Badge>
                            </p>
                            <p className="text-sm text-muted-foreground">
                              {item.version ? `配っています（版 ${shortVersion(item.version)}・ファイル ${item.fileCount} 個）` : '配るのをやめています'}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {`${personLabel(item.changedBy)}さんが ${formatDateTime(item.changedAt)} に変えました`}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-wrap gap-2">
                            <Button variant="outline" size="sm" onClick={() => setViewing(item)}>
                              これまでの版
                            </Button>
                            {item.version && item.canChange && (
                              <Button variant="ghost" size="sm" onClick={() => setStopping(item)}>
                                配るのをやめる
                              </Button>
                            )}
                            {!item.version && isAdmin && (
                              <Button variant="ghost" size="sm" onClick={() => setRemoving(item)}>
                                消す
                              </Button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </Card>
                )}
              </section>
            )
          })}
        </div>
      )}
      {isAdmin && <div className="mt-8 space-y-6"><AdminSkillSections /></div>}

      <VersionsDialog
        item={viewing}
        companyId={companyId}
        onOpenChange={(o) => !o && setViewing(null)}
        onChanged={(item) => {
          replace(item)
          setViewing(item)
        }}
        onConflict={shelf.reload}
        canRemove={isAdmin}
      />
      <ConfirmDialog
        open={stopping !== null}
        onOpenChange={(o) => !o && setStopping(null)}
        title={stopping ? `「${itemLabel(stopping)}」を配るのをやめますか？` : ''}
        description="みんなのアプリから消えます。これまでの版は残るので、「これまでの版」からいつでも戻せます。"
        confirmLabel="配るのをやめる"
        destructive
        onConfirm={async () => {
          const target = stopping!
          try {
            const result = await skillShelfApi.unpublish(companyId, target.id, target.version)
            replace(result.item)
            toast.success(`「${itemLabel(target)}」を配るのをやめました`)
          } catch (err) {
            toast.error(describeError(err))
            shelf.reload()
          }
          setStopping(null)
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={removing ? `「${itemLabel(removing)}」を消しますか？` : ''}
        description="これまでの版もすべて消え、元に戻せません。部署を削除する前や、置き場を空けるときに使います。"
        confirmLabel="消す"
        destructive
        onConfirm={async () => {
          const target = removing!
          try {
            await skillShelfApi.removeItem(companyId, target.id)
            shelf.setData((prev) => ({ items: (prev?.items ?? []).filter((x) => x.id !== target.id) }))
            toast.success(`「${itemLabel(target)}」を消しました`)
          } catch (err) {
            toast.error(describeError(err))
            shelf.reload()
          }
          setRemoving(null)
        }}
      />
    </div>
  )
}

/**
 * What 「この版に戻す」 does, in true words: an item handed out keeps its current version among the
 * earlier ones; one taken off (no current version) starts being handed out again.
 */
function restoreDescription(currentVersion: string | null): string {
  return currentVersion === null
    ? '配るのを再開し、この版がみんなのアプリに届きます。'
    : 'みんなのアプリに、この版が届きます。いま配っている版も残るので、あとで「これまでの版」から戻せます。'
}

/** Who asked for this version to be published (「公開のお願い」), from the history; null when nobody asked. */
function requesterOf(view: ShelfVersionsView, version: string) {
  return view.history.find((h) => h.action === 'publish' && h.version === version && h.requestedBy)?.requestedBy ?? null
}

function VersionsDialog({
  item,
  companyId,
  onOpenChange,
  onChanged,
  onConflict,
  canRemove,
}: {
  item: ShelfItemView | null
  companyId: string
  onOpenChange: (open: boolean) => void
  onChanged: (item: ShelfItemView) => void
  onConflict: () => void
  /** Owners and admins may remove old versions (never the current one). */
  canRemove: boolean
}) {
  const versions = useQuery<ShelfVersionsView>(item ? `skill-shelf-versions:${companyId}:${item.id}:${item.version ?? ''}` : null, () =>
    skillShelfApi.versions(companyId, item!.id),
  )
  const [busy, setBusy] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)

  return (
    <Dialog open={item !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item ? `「${itemLabel(item)}」のこれまでの版` : ''}</DialogTitle>
          <DialogDescription>前の版に戻すと、みんなのアプリにもその版が届きます。</DialogDescription>
        </DialogHeader>
        {versions.error && !versions.data ? (
          <ErrorState error={versions.error} onRetry={versions.reload} />
        ) : !versions.data ? (
          <ListSkeleton rows={2} />
        ) : (
          <ul aria-label="これまでの版" className="divide-y rounded-control border">
            {versions.data.versions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 space-y-0.5 text-sm">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {`版 ${shortVersion(v.version)}`}
                    {v.current && <Badge variant="success">いま配っている版</Badge>}
                  </p>
                  <p className="text-xs text-muted-foreground">{`${personLabel(v.publishedBy)}さん・${formatDateTime(v.publishedAt)}・ファイル ${v.fileCount} 個`}</p>
                  {requesterOf(versions.data!, v.version) && (
                    <p className="text-xs text-muted-foreground">{`${personLabel(requesterOf(versions.data!, v.version)!)}さんのお願いで公開しました`}</p>
                  )}
                  {v.autorun && <p className="text-xs text-muted-foreground">自動で動く部分があります（戻せるのはオーナーと管理者だけです）</p>}
                </div>
                {!v.current && item?.canChange && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => setRestoring(v.version)}
                  >
                    この版に戻す
                  </Button>
                )}
                {!v.current && canRemove && (
                  <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setRemoving(v.version)}>
                    この版を消す
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <ConfirmDialog
          open={restoring !== null}
          onOpenChange={(o) => !o && setRestoring(null)}
          title={restoring ? `版 ${shortVersion(restoring)} に戻しますか？` : ''}
          description={restoreDescription(versions.data?.item.version ?? null)}
          confirmLabel="この版に戻す"
          destructive={false}
          onConfirm={async () => {
            const version = restoring!
            setBusy(version)
            try {
              const result = await skillShelfApi.restore(companyId, item!.id, version, versions.data!.item.version)
              toast.success(`版 ${shortVersion(version)} に戻しました`)
              onChanged(result.item)
            } catch (err) {
              toast.error(describeError(err))
              onConflict()
              versions.reload()
            } finally {
              setBusy(null)
              setRestoring(null)
            }
          }}
        />
        <ConfirmDialog
          open={removing !== null}
          onOpenChange={(o) => !o && setRemoving(null)}
          title={removing ? `版 ${shortVersion(removing)} を消しますか？` : ''}
          description="この版には戻せなくなります。いま配っている版はそのままです。置き場を空けるときに使います。"
          confirmLabel="この版を消す"
          destructive
          onConfirm={async () => {
            const version = removing!
            try {
              const view = await skillShelfApi.removeVersion(companyId, item!.id, version)
              versions.setData(() => view)
              toast.success(`版 ${shortVersion(version)} を消しました`)
            } catch (err) {
              toast.error(describeError(err))
              versions.reload()
            }
            setRemoving(null)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

/**
 * Owners and admins only (the server answers anyone else 403, and nothing is asked for them): 「Skill を直せる人」 (moved
 * from 「フォルダ」, owner decision D5) and 「業務の手順」.
 */
function AdminSkillSections() {
  const { companyId, isAdmin } = useCompany()
  const departments = useQuery(isAdmin ? `departments:${companyId}` : null, () => departmentsApi.list(companyId))
  const members = useQuery(isAdmin ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))
  if (!isAdmin) return null
  return (
    <>
      <SkillEditorsCard companyId={companyId} departments={departments.data ?? []} members={members.data ?? []} />
      <BusinessStepSkills />
      <p className="text-small text-muted-foreground">ブラウザを操作する Skill の承認は「詳しい設定 › AI の安全 › ブラウザ操作」にあります。</p>
    </>
  )
}
