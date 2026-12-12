'use client'

// The form that registers a company API key or edits its settings. The key's
// value is a password field that is sent once and never shown again; editing
// never asks for it (replacing is its own dialog).
import { useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import type { BrokerAudience, BrokerCaps, BrokerKeyCreate, BrokerKeySummary, BrokerServiceView, BrokerView, Member } from '@/lib/api'
import {
  CAP_KEYS,
  CAP_LABELS,
  capOf,
  checkBrokerSecret,
  hostsOf,
  invalidHosts,
  invalidModels,
  invalidPathPrefixes,
  isValidBrokerServiceName,
  modelsOf,
  pathPrefixesOf,
} from '@/lib/key-broker'

const OTHER = '__other__'
/** Per person: as dial ② says, always allowed (added), or never (removed). */
type PersonChoice = 'follow' | 'add' | 'remove'

export interface KeyFormValues {
  service: string
  displayName: string
  secret: string
  destinations: { hosts: string[]; pathPrefixes: string[]; models: string[] }
  audience: BrokerAudience
  caps: BrokerCaps
  allowPrivateContent: boolean
}

export function KeyForm({
  view,
  members,
  editing,
  busy,
  onSubmit,
  onCancel,
  fixedService,
}: {
  view: BrokerView
  members: Member[]
  /** The key being edited; undefined = registering a new one. */
  editing?: BrokerKeySummary
  busy: boolean
  onSubmit: (values: KeyFormValues) => void
  onCancel: () => void
  /**
   * Registering for one connector (its page's 「鍵を登録する」): the service and where the key goes are the
   * connector's declaration — shown, never chosen. The server checks them as for any company key.
   */
  fixedService?: { service: string; label: string; host: string }
}) {
  const id = useId()
  const services: BrokerServiceView[] = view.services
  const [serviceChoice, setServiceChoice] = useState(editing ? editing.service : services[0]?.service ?? OTHER)
  const [customService, setCustomService] = useState('')
  const service = fixedService ? fixedService.service : serviceChoice === OTHER ? customService.trim() : serviceChoice
  const known = services.find((s) => s.service === service)
  /** A registered service (K9): its keys go to its one host, nowhere else. */
  const relay = known?.relay ?? null
  /**
   * Where the key goes when the service decides it: a built-in service's own
   * hosts or a registered service's one host — derived from the service the
   * form names now (also a built-in name typed under その他), never a field
   * that keeps what an earlier choice put there. The server refuses anything
   * else; null = typed hosts (a service the server does not know).
   */
  const fixedHosts: readonly string[] | null = relay ? [relay.host] : known?.builtin ? known.defaultHosts : fixedService ? [fixedService.host] : null
  const [displayName, setDisplayName] = useState(editing?.displayName ?? '')
  const [secret, setSecret] = useState('')
  const [hosts, setHosts] = useState(fixedHosts ? '' : (editing?.destinations.hosts ?? []).join('\n'))
  const [paths, setPaths] = useState((editing?.destinations.pathPrefixes ?? []).join('\n'))
  const [models, setModels] = useState((editing?.destinations.models ?? []).join('\n'))
  const [allDepartments, setAllDepartments] = useState(editing?.audience.allDepartments ?? true)
  const [departmentIds, setDepartmentIds] = useState<string[]>(editing?.audience.departmentIds ?? [])
  const [everyone, setEveryone] = useState(editing?.audience.everyone ?? true)
  const [people, setPeople] = useState<Record<string, PersonChoice>>(() => {
    const out: Record<string, PersonChoice> = {}
    for (const u of editing?.audience.addUserIds ?? []) out[u] = 'add'
    for (const u of editing?.audience.removeUserIds ?? []) out[u] = 'remove'
    return out
  })
  const [caps, setCaps] = useState<Record<keyof BrokerCaps, string>>(() =>
    Object.fromEntries(CAP_KEYS.map((k) => [k, editing?.caps[k] != null ? String(editing.caps[k]) : ''])) as Record<keyof BrokerCaps, string>
  )
  const [allowPrivate, setAllowPrivate] = useState(editing?.allowPrivateContent ?? false)

  // Shown: what is written wrongly. Not shown, but blocking: what is still missing.
  const errors: string[] = []
  if (service && !isValidBrokerServiceName(service)) errors.push('サービス名は半角の小文字・数字・「-」「_」で書いてください')
  const secretCheck = editing || !secret ? null : checkBrokerSecret(secret)
  if (secretCheck && 'error' in secretCheck) errors.push('キーは8文字以上、空白なしで貼り付けてください')
  const hostsText = fixedHosts ? fixedHosts.join('\n') : hosts
  const badHosts = invalidHosts(hostsText)
  if (badHosts.length) errors.push(`送り先に使えない書き方があります: ${badHosts.join('、')}（「*」・IP アドレス・localhost・https:// やパスは書けません）`)
  const missing = !service || !displayName.trim() || (!editing && !secret.trim()) || hostsOf(hostsText).length === 0
    || (!allDepartments && departmentIds.length === 0)
  const badPaths = invalidPathPrefixes(paths)
  if (badPaths.length) errors.push(`パスに使えない書き方があります: ${badPaths.join('、')}`)
  const badModels = invalidModels(models)
  if (badModels.length) errors.push(`モデル名に使えない書き方があります: ${badModels.join('、')}`)
  const capValues = Object.fromEntries(CAP_KEYS.map((k) => [k, capOf(caps[k])])) as Record<keyof BrokerCaps, number | null | undefined>
  if (CAP_KEYS.some((k) => capValues[k] === undefined)) errors.push('上限は 1 以上の整数で書いてください（空欄 = 上限なし）')

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (errors.length || missing) return
    onSubmit({
      service,
      displayName: displayName.trim(),
      secret: secret.trim(),
      destinations: { hosts: fixedHosts ? [...fixedHosts] : hostsOf(hosts), pathPrefixes: pathPrefixesOf(paths), models: modelsOf(models) },
      audience: {
        allDepartments,
        departmentIds: allDepartments ? [] : departmentIds,
        everyone,
        // Under 全員 additions mean nothing. Removals always go back: a key whose people come by 所属 or group
        // (key-broker.md "Who may use a company key") keeps someone taken off it under 指定した人 too.
        addUserIds: everyone ? [] : Object.entries(people).filter(([, v]) => v === 'add').map(([u]) => u),
        removeUserIds: Object.entries(people).filter(([, v]) => v === 'remove').map(([u]) => u),
        // This page does not edit the 所属 / group lists yet: it sends back what the key has.
        ...(editing?.audience.memberDepartmentIds !== undefined ? { memberDepartmentIds: [...editing.audience.memberDepartmentIds] } : {}),
        ...(editing?.audience.groupIds !== undefined ? { groupIds: [...editing.audience.groupIds] } : {}),
      },
      caps: capValues as BrokerCaps,
      allowPrivateContent: allowPrivate,
    })
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>{editing ? 'API キーの設定を変更' : fixedService ? `「${fixedService.label}」の鍵を登録` : '会社の API キーを登録'}</DialogTitle>
        <DialogDescription>
          キーはサーバーで暗号化して保管し、登録したあとは誰にも（管理者にも）表示されません。AI には短い時間だけ使える通行証が渡されます。
        </DialogDescription>
      </DialogHeader>

      {fixedService ? (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-control bg-surface-sunken px-3 py-2 text-body" aria-label="このつなぎ先に決まっています">
            <dt className="text-muted-foreground">サービス</dt><dd className="font-medium">{fixedService.label}</dd>
            <dt className="text-muted-foreground">送り先</dt><dd className="font-mono">{hostsText.split('\n').join('、')}</dd>
          </dl>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-name`}>名前</Label>
            <Input id={`${id}-name`} placeholder={`例：${fixedService.label}の会社の鍵`} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
        </>
      ) : (
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={`${id}-service`}>サービス</Label>
          <select
            id={`${id}-service`}
            className="h-9 rounded-md border bg-transparent px-2 text-sm"
            value={serviceChoice}
            disabled={!!editing}
            onChange={(e) => setServiceChoice(e.target.value)}
          >
            {services.map((s) => (
              <option key={s.service} value={s.service}>
                {s.label}
              </option>
            ))}
            {!editing && <option value={OTHER}>その他（名前を入力）</option>}
          </select>
          {serviceChoice === OTHER && (
            <Input aria-label="サービス名" placeholder="例: my-crm" value={customService} onChange={(e) => setCustomService(e.target.value)} />
          )}
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-name`}>名前</Label>
          <Input id={`${id}-name`} placeholder="例: 営業部の Gemini" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </div>
      </div>
      )}

      {!editing && (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-secret`}>キー</Label>
          <Input
            id={`${id}-secret`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">発行元の画面からコピーして貼り付けます。保存後は末尾4文字だけが表示されます。</p>
        </div>
      )}

      {!fixedService && (
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">送ってよい宛先</legend>
        <Textarea aria-label="送ってよいホスト" className="min-h-16 font-mono" readOnly={!!fixedHosts} value={hostsText} onChange={(e) => setHosts(e.target.value)} />
        <p className="text-xs text-muted-foreground">
          {relay
            ? `このサービスの送り先は、登録したときの ${relay.host} に決まっています（「登録したサービス」で変えられます）。`
            : fixedHosts
              ? `このサービスの送り先は ${fixedHosts.join('、')} に決まっています。`
              : '1行に1つ、ホスト名をそのまま書きます（例: api.example.com）。'}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Textarea aria-label="使ってよいパス" placeholder="パスを絞る場合（例: /v1beta/models/）" className="min-h-16 font-mono" value={paths} onChange={(e) => setPaths(e.target.value)} />
          <Textarea aria-label="使ってよいモデル" placeholder="モデルを絞る場合（例: gemini-2.5-flash）" className="min-h-16 font-mono" value={models} onChange={(e) => setModels(e.target.value)} />
        </div>
      </fieldset>

      )}

      <Disclose open={!fixedService} summary="使える部署と人" hint={`${allDepartments ? '全社' : '選んだ部署'}・${everyone ? '全員' : '指定した人'}`}>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">どの部署の仕事で使えるか</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`${id}-work`} checked={allDepartments} onChange={() => setAllDepartments(true)} />
            全社
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`${id}-work`} checked={!allDepartments} onChange={() => setAllDepartments(false)} />
            選んだ部署だけ
          </label>
        </div>
        {!allDepartments && (
          <div className="flex flex-wrap gap-x-4 gap-y-1" role="group" aria-label="使える部署">
            {view.departments.map((d) => (
              <label key={d.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={departmentIds.includes(d.id)}
                  onChange={(e) => setDepartmentIds((ids) => (e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id)))}
                />
                {d.name}
              </label>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          AI への相談がどの部署のフォルダで行われているかで決まります。部署を選ぶと、それ以外の部署や部署の外での相談では使えません。
        </p>
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">使える人</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`${id}-who`} checked={everyone} onChange={() => setEveryone(true)} />
            全員
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`${id}-who`} checked={!everyone} onChange={() => setEveryone(false)} />
            指定した人だけ
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          {everyone ? '使わせたくない人だけ「使えない」にします。' : '使ってよい人を「使える」にします。'}
        </p>
        <ul className="divide-y rounded-md border">
          {members.map((m) => {
            const name = m.name || m.email || '名前未設定'
            const choice = people[m.userId] ?? 'follow'
            const value = everyone ? (choice === 'remove' ? 'remove' : 'follow') : choice === 'add' ? 'add' : 'follow'
            return (
              <li key={m.userId} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <select
                  aria-label={`${name}の扱い`}
                  className="h-8 rounded-md border bg-transparent px-2 text-sm"
                  value={value}
                  onChange={(e) => setPeople((p) => ({ ...p, [m.userId]: e.target.value as PersonChoice }))}
                >
                  {everyone ? (
                    <>
                      <option value="follow">使える</option>
                      <option value="remove">使えない（除外）</option>
                    </>
                  ) : (
                    <>
                      <option value="follow">使えない</option>
                      <option value="add">使える</option>
                    </>
                  )}
                </select>
              </li>
            )
          })}
        </ul>
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">1日の上限（空欄 = 上限なし）</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {CAP_KEYS.map((k) => (
            <label key={k} className="grid gap-1 text-xs text-muted-foreground">
              {CAP_LABELS[k]}
              <Input inputMode="numeric" aria-label={CAP_LABELS[k]} value={caps[k]} onChange={(e) => setCaps((c) => ({ ...c, [k]: e.target.value }))} />
            </label>
          ))}
        </div>
      </fieldset>

      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={allowPrivate} onChange={(e) => setAllowPrivate(e.target.checked)} />
        <span>
          非公開の内容を送ってよい
          <span className="block text-xs text-muted-foreground">オンにすると、非公開フォルダの内容をこのサービスに送るときの確認を省きます。</span>
        </span>
      </label>

      </Disclose>

      {errors.length > 0 && (
        <ul className="text-sm text-destructive" role="alert">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          キャンセル
        </Button>
        <Button type="submit" disabled={busy || missing || errors.length > 0}>
          {busy ? '保存しています…' : editing ? '保存' : '登録'}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** The create body from the form (the value is sent once, here). */
export function createBody(v: KeyFormValues): BrokerKeyCreate {
  return {
    service: v.service,
    displayName: v.displayName,
    secret: v.secret,
    destinations: v.destinations,
    audience: v.audience,
    caps: v.caps,
    allowPrivateContent: v.allowPrivateContent,
  }
}

/**
 * Registering for a connector folds who may use the key under one line (the same settings as 「API キー」, one rule), so the
 * dialog shows what is decided for the connector first. Elsewhere the fields stay open, as before.
 */
function Disclose({ open, summary, hint, children }: { open: boolean; summary: string; hint: string; children: React.ReactNode }) {
  if (open) return <>{children}</>
  return (
    <details className="group grid gap-4 border-t pt-3">
      <summary className="flex cursor-pointer items-center justify-between text-body font-medium">
        <span>{summary}</span>
        <span className="text-small font-normal text-muted-foreground">{hint}</span>
      </summary>
      <div className="mt-3 grid gap-5">
        <p className="text-small text-muted-foreground">どの部署の仕事で使えるか・使える人・1日の上限は、API キーの画面と同じ決め方です。</p>
        {children}
      </div>
    </details>
  )
}
