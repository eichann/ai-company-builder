'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { Check } from '@phosphor-icons/react'

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import type { Department, Member, MemberGroup } from '@/lib/api'
import { isAdminRole } from '@/lib/format'
import { readerKey, type Reader } from '@/lib/place-readers'
import { cn } from '@/lib/utils'

/** Said wherever readers are chosen (owners and admins are never chosen: they always read). */
export const OWNERS_ALWAYS_READ = 'オーナーと管理者は、選ばなくてもいつでもすべてを見られます。'

export interface ReaderLookups {
  members: Member[]
  departments: Department[]
  groups: MemberGroup[]
  /** The server's label of a subject the lists above lack (a department manager gets no group list). */
  labels?: Map<string, string>
}

export function readerLabel(r: Reader, l: ReaderLookups): string {
  if (r.subjectType === 'department') {
    const name = l.departments.find((d) => d.id === r.subjectId)?.name
    return name ? `${name}に所属する人` : l.labels?.get(readerKey(r)) ?? '（削除された部署）'
  }
  if (r.subjectType === 'group') {
    const name = l.groups.find((g) => g.id === r.subjectId)?.name
    return name ? `${name}の人` : l.labels?.get(readerKey(r)) ?? '（削除されたまとまり）'
  }
  const m = l.members.find((x) => x.userId === r.subjectId)
  return m ? m.name || m.email || '名前未設定' : l.labels?.get(readerKey(r)) ?? 'もういない人'
}

/**
 * The searchable list who-reads is chosen from: departments, 見える人のまとまり and people, mixed. Owners and
 * admins are not offered (they always read), except one already chosen, so that it can be taken off.
 */
export function ReaderPicker({ lookups, chosen, onToggle }: { lookups: ReaderLookups; chosen: readonly Reader[]; onToggle: (r: Reader) => void }) {
  const keys = new Set(chosen.map(readerKey))
  const option = (r: Reader, label: string, detail?: string): ReactNode => {
    const on = keys.has(readerKey(r))
    return (
      <CommandItem
        key={readerKey(r)}
        value={`${label} ${detail ?? ''} ${readerKey(r)}`}
        onSelect={() => onToggle(r)}
        role="option"
        aria-selected={on}
        className="gap-3 py-2"
      >
        <span
          aria-hidden="true"
          className={cn('flex size-4 items-center justify-center rounded-small border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}
        >
          {on && <Check size={12} weight="bold" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{label}</span>
          {detail && <span className="block truncate text-small text-muted-foreground">{detail}</span>}
        </span>
      </CommandItem>
    )
  }
  const people = lookups.members.filter((m) => !isAdminRole(m.role) || keys.has(readerKey({ subjectType: 'user', subjectId: m.userId })))
  return (
    <Command className="rounded-control border" loop>
      <CommandInput placeholder="名前・部署・まとまりで絞り込む" />
      <CommandList className="max-h-64">
        <CommandEmpty>見つかりません</CommandEmpty>
        {lookups.departments.length > 0 && (
          <CommandGroup heading="部署に所属する人">
            {lookups.departments.map((d) => option({ subjectType: 'department', subjectId: d.id }, `${d.name}に所属する人`))}
          </CommandGroup>
        )}
        {lookups.groups.length > 0 && (
          <CommandGroup heading="見える人のまとまり">
            {lookups.groups.map((g) => option({ subjectType: 'group', subjectId: g.id }, `${g.name}の人`, `${g.memberIds.length}人`))}
          </CommandGroup>
        )}
        <CommandGroup heading="人">
          {people.map((m) => option({ subjectType: 'user', subjectId: m.userId }, m.name || m.email || '名前未設定', m.email ?? undefined))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

/** Where a group of people is made. */
export function GroupsHint({ companyId }: { companyId: string }) {
  return (
    <p className="text-small text-muted-foreground">
      メンバーの組み合わせは
      <Link href={`/companies/${companyId}/groups`} className="underline underline-offset-2">
        「見える人のまとまり」
      </Link>
      で作れます。
    </p>
  )
}
