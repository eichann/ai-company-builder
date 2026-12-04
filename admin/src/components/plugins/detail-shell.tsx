'use client'

// The frame of a business's and a connector's page (管理画面の整理, the owner's approved mock 2026-12-04): a header
// (where it sits, its name and state, a line under it, a secondary action), tabs addressed by the URL (`?tab=work`, so a
// link can open one), and the content at a reading width. Cards of settings are rows with the words on the left and the
// control on the right, a footer for the card's own save, and a red-framed card for what stops things.
import type { ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { CaretRight } from '@phosphor-icons/react'

import { cn } from '@/lib/utils'

export interface DetailTab {
  key: string
  label: string
  /** A small count beside the label (setup left on that tab). */
  count?: number
}

/** The tab the URL names (`?tab=`), else the first; a key not among the tabs falls back to the first. */
export function useTab(tabs: readonly DetailTab[]): string {
  const asked = useSearchParams()?.get('tab') ?? null
  return tabs.some((t) => t.key === asked) ? (asked as string) : tabs[0]?.key ?? ''
}

export function DetailShell({ place, placeHref, title, badges, description, actions, tabs, current, children }: {
  place: string
  placeHref: string
  title: string
  badges?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  tabs: readonly DetailTab[]
  current: string
  children: ReactNode
}) {
  const path = usePathname() ?? ''
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 pb-8">
      <div className="space-y-2">
        <nav aria-label="いまの場所" className="flex items-center gap-1 text-small text-muted-foreground">
          <Link href={placeHref} className="underline-offset-4 hover:underline">{place}</Link>
          <CaretRight size={12} aria-hidden />
          <span>{title}</span>
        </nav>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h1 className="flex flex-wrap items-center gap-2 text-page">{title}{badges}</h1>
            {description && <div className="text-body text-muted-foreground">{description}</div>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
        </div>
      </div>
      <nav aria-label="タブ" className="flex flex-wrap gap-1 border-b">
        {tabs.map((t) => (
          <Link key={t.key} href={`${path}?tab=${encodeURIComponent(t.key)}`} scroll={false}
            aria-current={t.key === current ? 'page' : undefined}
            className={cn('-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-body', t.key === current ? 'border-primary font-medium text-text' : 'border-transparent text-muted-foreground hover:text-text')}>
            {t.label}
            {t.count ? <span className="rounded-full bg-warning-bg px-1.5 text-caption text-warning-text">{t.count}</span> : null}
          </Link>
        ))}
      </nav>
      <div className="space-y-6">{children}</div>
    </div>
  )
}

/** A card of settings: a title (and a line), rows, and a footer for its own save. `danger`: the red-framed card. */
export function SettingsCard({ title, description, action, footer, danger, children, label }: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  footer?: ReactNode
  danger?: boolean
  children?: ReactNode
  /** The region's accessible name, when the title is not plain text. */
  label?: string
}) {
  return (
    <section aria-label={label ?? (typeof title === 'string' ? title : undefined)}
      className={cn('overflow-hidden rounded-card border bg-card', danger && 'border-danger-border')}>
      <div className={cn('flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4', danger && 'border-danger-border')}>
        <div className="min-w-0 space-y-0.5">
          <h2 className={cn('text-title', danger && 'text-danger-text')}>{title}</h2>
          {description && <p className="text-small text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children && <div className="divide-y">{children}</div>}
      {footer && <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-surface-sunken px-5 py-3">{footer}</div>}
    </section>
  )
}

/** One row of a settings card: what it is on the left, the control on the right. */
export function SettingRow({ label, help, children, id }: { label: ReactNode; help?: ReactNode; children?: ReactNode; id?: string }) {
  return (
    <div id={id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-body font-medium">{label}</div>
        {help && <div className="text-small text-muted-foreground">{help}</div>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

/** A plain card with a title, for read-only content. */
export function InfoCard({ title, action, children, label }: { title: ReactNode; action?: ReactNode; children: ReactNode; label?: string }) {
  return (
    <section aria-label={label ?? (typeof title === 'string' ? title : undefined)} className="overflow-hidden rounded-card border bg-card">
      <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
        <h2 className="text-title">{title}</h2>
        {action}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  )
}

/** The select of these pages (one look). */
export const SELECT_CLASS = 'h-control min-w-56 rounded-control border border-input bg-background px-2 text-body'
