'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { toast } from 'sonner'
import { PencilSimple, ShieldSlash, SignOut } from '@phosphor-icons/react'

import { ConfirmByTypingDialog } from '@/components/app/confirm-by-typing'
import { EmptyState, PageHeader } from '@/components/app/states'
import { AdvancedCrumb } from '@/components/advanced/crumb'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { companiesApi } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDate, roleLabel } from '@/lib/format'
import { useQuery } from '@/lib/use-query'
import { NO_FOLDER_WORDS } from '@/lib/company-folder'

export default function SettingsPage() {
  const router = useRouter()
  const { user } = useAuth()
  const { companyId, company, role, isAdmin, refresh, hasCompanyFolder } = useCompany()
  const members = useQuery(`members:${companyId}`, () => companiesApi.getMembers(companyId))
  const [leaving, setLeaving] = useState(false)
  const [renaming, setRenaming] = useState(false)

  if (role !== null && !isAdmin) {
    return (
      <>
        <AdvancedCrumb />
        <PageHeader title="会社の情報" />
        <EmptyState icon={ShieldSlash} title="このページはオーナーと管理者だけが使えます" />
      </>
    )
  }

  const c = company.data
  const owner = members.data?.find((m) => m.role === 'owner')

  const leave = async () => {
    if (!user) return
    try {
      await companiesApi.removeMember(companyId, user.id)
      toast.success(`${c?.name ?? '会社'} から退出しました`)
      router.replace('/dashboard')
    } catch (err) {
      toast.error('退出できませんでした', { description: describeError(err) })
      throw err
    }
  }

  return (
    <>
      <AdvancedCrumb />
      <PageHeader title="会社の情報" />
      <div className="space-y-6">
        <Card>
          <CardHeader className="pb-4">
            <CardTitle>会社の情報</CardTitle>
          </CardHeader>
          <dl className="divide-y border-t text-sm">
            <Field
              label="会社名"
              value={
                c ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{c.name}</span>
                    <Button variant="outline" size="sm" onClick={() => setRenaming(true)}>
                      <PencilSimple />
                      名前を変更
                    </Button>
                  </div>
                ) : undefined
              }
            />
            <Field label="オーナー" value={members.data ? (owner ? owner.name || owner.email : '—') : undefined} />
            <Field label="あなたの役割" value={role ? roleLabel(role) : undefined} />
            <Field label="作成日" value={c ? formatDate(c.createdAt) : undefined} />
          </dl>
        </Card>

        <Card>
          <CardHeader className="pb-4">
            <CardTitle>組み込みのルールと止められた同期</CardTitle>
            <CardDescription>使えない文字の名前など、どの会社でも変えられない決まりの説明と、サーバーが止めた同期の記録です（前の「セキュリティ」）。</CardDescription>
          </CardHeader>
          <div className="border-t px-5 py-3">
            <Button variant="outline" size="sm" asChild>
              <Link href={`/companies/${companyId}/advanced/info/rules`}>開く</Link>
            </Button>
          </div>
        </Card>

        <Card>
          <CardHeader className="pb-4">
            <CardTitle>気になる動き</CardTitle>
            <CardDescription>パスワードの間違いが続いた、ふだんよりずっと多く受け取った、などサーバーが見つけたことの一覧と、Slack でも知らせるかどうかです。</CardDescription>
          </CardHeader>
          <div className="border-t px-5 py-3">
            <Button variant="outline" size="sm" asChild>
              <Link href={`/companies/${companyId}/alerts`}>開く</Link>
            </Button>
          </div>
        </Card>

        <Card>
          <CardHeader className="pb-4">
            <CardTitle>気づきの数</CardTitle>
            <CardDescription>アプリの「気づき」を種類ごとに、出した数と押された数の合計で見られます。だれの数かは出ません。</CardDescription>
          </CardHeader>
          <div className="border-t px-5 py-3">
            <Button variant="outline" size="sm" asChild>
              <Link href={`/companies/${companyId}/advanced/info/insights`}>開く</Link>
            </Button>
          </div>
        </Card>

        {role === 'admin' && (
          <Card className="border-destructive/30">
            <CardHeader className="pb-5">
              <CardTitle className="text-destructive">危険な操作</CardTitle>
              <CardDescription>取り消せない操作です。</CardDescription>
            </CardHeader>
            <div className="flex flex-col gap-3 border-t border-destructive/20 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-sm">
                <div className="font-medium">この会社から退出</div>
                <p className="text-muted-foreground">
                  管理画面とデスクトップアプリから、この会社にアクセスできなくなります。戻るには新しい招待が必要です。
                </p>
              </div>
              <Button variant="destructive" onClick={() => setLeaving(true)} className="shrink-0">
                <SignOut />
                退出する
              </Button>
            </div>
          </Card>
        )}
      </div>

      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent>
          {renaming && c && (
            <RenameForm
              current={c.name}
              onCancel={() => setRenaming(false)}
              onSave={async (name) => {
                try {
                  await companiesApi.rename(companyId, name)
                  toast.success(`会社名を「${name}」に変更しました`)
                  setRenaming(false)
                  refresh()
                } catch (err) {
                  toast.error('会社名を変更できませんでした', { description: describeError(err) })
                  throw err
                }
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmByTypingDialog
        open={leaving}
        onOpenChange={setLeaving}
        title="この会社から退出"
        description={hasCompanyFolder ? '退出すると、この会社のファイルやAIスキルを同期できなくなります。PCにある会社のフォルダは残りますが、非公開フォルダは、次に同期したときにPCから削除されます。そのとき、まだ届けていない変更も一緒に消えます。' : NO_FOLDER_WORDS.leaveCompany}
        confirmText={c?.name ?? ''}
        confirmLabel="退出する"
        onConfirm={leave}
      />
    </>
  )
}

function Field({ label, value }: { label: string; value: React.ReactNode | undefined }) {
  return (
    <div className="grid gap-1 px-5 py-3 sm:grid-cols-[10rem_1fr] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value === undefined ? <Skeleton className="h-4 w-40" /> : value}</dd>
    </div>
  )
}

const MAX_NAME_LENGTH = 100

function RenameForm({ current, onCancel, onSave }: { current: string; onCancel: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(current)
  const [busy, setBusy] = useState(false)
  const trimmed = name.trim()
  const invalid = trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (invalid || trimmed === current) return
    setBusy(true)
    try {
      await onSave(trimmed)
    } catch {
      // Toast shown by the caller; keep the dialog open.
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>会社名を変更</DialogTitle>
        <DialogDescription>
          管理画面とデスクトップアプリに表示される名前が変わります。共有フォルダやURLは変わりません。
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="company-name">会社名</Label>
        <Input
          id="company-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={MAX_NAME_LENGTH + 20}
          autoFocus
          aria-invalid={invalid || undefined}
          aria-describedby="company-name-hint"
        />
        <p id="company-name-hint" className="text-xs text-muted-foreground">
          {trimmed.length === 0 ? '会社名を入力してください。' : trimmed.length > MAX_NAME_LENGTH ? `${MAX_NAME_LENGTH}文字以内にしてください。` : `${trimmed.length} / ${MAX_NAME_LENGTH}文字`}
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          キャンセル
        </Button>
        <Button type="submit" disabled={busy || invalid || trimmed === current}>
          {busy ? '保存しています…' : '保存'}
        </Button>
      </DialogFooter>
    </form>
  )
}
