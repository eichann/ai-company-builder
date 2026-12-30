'use client'

import { useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useTheme } from 'next-themes'
import {
  ArrowSquareOut,
  BookOpenText,
  Briefcase,
  Buildings,
  CalendarCheck,
  ChatText,
  CaretUpDown,
  Check,
  Desktop,
  FolderSimple,
  GearSix,
  House,
  Lightning,
  List,
  Moon,
  Plus,
  PlugsConnected,
  SignOut,
  Sun,
  TreeStructure,
  Users,
  UsersFour,
} from '@phosphor-icons/react'
import type { Icon } from '@phosphor-icons/react'

import { AgentStopProvider } from '@/components/agent-stop/agent-stop-context'
import { StopBar } from '@/components/agent-stop/stop-bar'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/lib/auth-context'
import { useCompany } from '@/lib/company-context'
import { offersCompanyCreation } from '@/lib/company-creation'
import { isAdminRole, roleLabel } from '@/lib/format'
import { ADMIN_GUIDE_PATH } from '@/lib/redirect'
import { cn } from '@/lib/utils'

interface NavItem {
  /** Path below /companies/[id]; '' is the overview. */
  segment: string
  label: string
  icon: Icon
  /** Who sees the item; everyone when omitted. */
  visible?: (c: NavContext) => boolean
}

export interface NavContext {
  isAdmin: boolean
  isManager: boolean
  /** The log's viewer setting lets this user read it (see CompanyContextValue). */
  canViewAgentEvents: boolean
  /** The company has the shared company folder (see CompanyContextValue); absent = it has. */
  hasCompanyFolder?: boolean
  /** On 「Skill を直せる人」 somewhere (see CompanyContextValue). */
  isSkillEditor?: boolean
}

/**
 * The menu (管理画面の見直し 2-3, owner decisions 2026-11-02; グループ管理 (見える人のまとまり until 2026-12-12) added 2026-11-09; 自動の仕事 2026-11-11): six places used day to day, and
 * 「詳しい設定」 alone at the bottom (`ADVANCED_ITEM`) — 仕事の進め方・会社の暦・来た連絡の決まり・
 * AI の安全・会社の情報 are inside it. A department manager (部署の管理役) sees ホーム・部署・フォルダ;
 * a member ホーム・部署. Pages left out of the menu still answer their own URL (each checks who may
 * use it), and the old URLs lead to the new places.
 */
export const NAV_ITEMS: NavItem[] = [
  { segment: '', label: 'ホーム', icon: House },
  { segment: 'members', label: 'メンバー', icon: Users, visible: (c) => c.isAdmin },
  // グループ管理 (owners and admins): who may see a place, reached from the menu too (owner decision 2026-11-09).
  { segment: 'groups', label: 'グループ管理', icon: UsersFour, visible: (c) => c.isAdmin },
  { segment: 'departments', label: '部署', icon: TreeStructure },
  // 「権限」 and 「非公開フォルダ」 as one (管理画面の見直し 2-3).
  // Not for a company without the shared folder: nothing there to manage (the page itself says so).
  { segment: 'folders', label: 'フォルダ', icon: FolderSimple, visible: (c) => c.hasCompanyFolder !== false && (c.isAdmin || c.isManager) },
  // Skill (管理画面の整理 段5, owner decisions D1・D5・D6): owners and admins in every company (who may change Skills, the
  // business steps' Skills); in a company without the shared folder also its 部署の管理役 and 「Skill を直せる人」 (the
  // shelf and the requests they may decide). A company with the folder has nothing for them here yet (D6).
  { segment: 'skills', label: 'Skill', icon: Lightning, visible: (c) => c.isAdmin || (c.hasCompanyFolder === false && (c.isManager || !!c.isSkillEditor)) },
  // 業務 and つなぎ先 apart (管理画面の整理, owner decisions D1・D7 2026-12-04): the business plugins and the outside
  // services they use. Owners and admins only, like the server (a department manager's per-deal roles stay in the app).
  { segment: 'business', label: '業務', icon: Briefcase, visible: (c) => c.isAdmin },
  { segment: 'integrations', label: 'つなぎ先', icon: PlugsConnected, visible: (c) => c.isAdmin },
  // 自動の仕事 (owners and admins; jobs.md "The screens", PR 4): approving and stopping is day-to-day work.
  { segment: 'jobs', label: '自動の仕事', icon: CalendarCheck, visible: (c) => c.isAdmin },
  // The work stories handed to the person (仕事の説明): where an FDE, an admin, looks for wasted work. Each sees their own
  // only — the server answers the list a person is on, whatever their role.
  { segment: 'work-stories', label: '仕事の説明', icon: ChatText, visible: (c) => c.isAdmin },
]

/** 「詳しい設定」: owners and admins (owner decision 2026-11-02: shown to admins, tucked away). */
export const ADVANCED_ITEM: NavItem = { segment: 'advanced', label: '詳しい設定', icon: GearSix, visible: (c) => c.isAdmin }

/**
 * 「管理者の手引き」 (server.md "The administrator guide") is shown to whoever the server lets read
 * it: an owner or admin of this company or of any other one in their list. Members and 部署の管理役
 * do not see it (the server answers them 404 anyway).
 */
export function showsAdminGuide(currentRole: string | null, companies: readonly { role?: string }[] | undefined): boolean {
  return isAdminRole(currentRole) || (companies ?? []).some((c) => isAdminRole(c.role))
}

const NAV_LINK_CLASS = 'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'

export function AppShell({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const { company } = useCompany()

  return (
    <AgentStopProvider>
    <div className="flex min-h-dvh">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground lg:flex">
        <SidebarContent />
      </aside>

      {/* Tablet / phone: top bar + drawer */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent>
          <SheetTitle>メニュー</SheetTitle>
          <SheetDescription>会社の切り替えとページ移動</SheetDescription>
          <SidebarContent onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur lg:hidden">
          <Button variant="ghost" size="icon-sm" onClick={() => setMobileOpen(true)} aria-label="メニューを開く">
            <List size={18} />
          </Button>
          <span className="truncate text-sm font-medium">{company.data?.name ?? ''}</span>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
          {/* 「AI を止める」 on every page (owner/admin; agent-stop.md). */}
          <StopBar />
          {children}
        </main>
      </div>
    </div>
    </AgentStopProvider>
  )
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname()
  const { companyId, isAdmin, managedDepartmentIds, canViewAgentEvents, hasCompanyFolder, isSkillEditor, role, companies } = useCompany()
  const navContext: NavContext = { isAdmin, isManager: managedDepartmentIds.length > 0, canViewAgentEvents, hasCompanyFolder, isSkillEditor }
  const base = `/companies/${companyId}`

  return (
    <div className="flex h-full flex-col">
      <div className={cn('p-3', onNavigate && 'pr-11')}>
        <CompanySwitcher onNavigate={onNavigate} />
      </div>
      <nav aria-label="メインメニュー" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2">
        {NAV_ITEMS.filter((item) => !item.visible || item.visible(navContext)).map((item) => (
          <NavLink key={item.segment} item={item} base={base} pathname={pathname} onNavigate={onNavigate} />
        ))}
      </nav>
      {ADVANCED_ITEM.visible?.(navContext) && (
        <nav aria-label="詳しい設定" className="px-3 pb-2">
          <NavLink item={ADVANCED_ITEM} base={base} pathname={pathname} onNavigate={onNavigate} />
        </nav>
      )}
      {showsAdminGuide(role, companies.data) && (
        <nav aria-label="ヘルプ" className="px-3 pb-2">
          {/* Served by the API (/manual-admin/, owners and admins only), in a tab of its own. */}
          <a href={ADMIN_GUIDE_PATH} target="_blank" rel="noopener noreferrer" onClick={onNavigate} className={NAV_LINK_CLASS}>
            <BookOpenText size={18} />
            <span className="flex-1">管理者の手引き</span>
            <ArrowSquareOut size={14} aria-hidden="true" />
          </a>
        </nav>
      )}
      <div className="border-t border-sidebar-border p-3">
        <UserMenu />
      </div>
    </div>
  )
}

function NavLink({ item, base, pathname, onNavigate }: { item: NavItem; base: string; pathname: string; onNavigate?: () => void }) {
  const href = item.segment ? `${base}/${item.segment}` : base
  const active = item.segment ? pathname.startsWith(href) : pathname === base
  const IconComponent = item.icon
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        NAV_LINK_CLASS,
        active && 'bg-sidebar-accent font-medium text-sidebar-foreground'
      )}
    >
      <IconComponent size={18} weight={active ? 'fill' : 'regular'} />
      {item.label}
    </Link>
  )
}

function CompanySwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const router = useRouter()
  const pathname = usePathname()
  const { companyId, company, companies, role } = useCompany()
  const { user } = useAuth()

  if (!company.data) {
    return (
      <div className="flex items-center gap-2.5 px-1.5 py-1.5">
        <Skeleton className="size-8 rounded-control" />
        <div className="space-y-1.5">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
    )
  }

  const current = company.data
  // Keep the user on the same section when switching companies.
  const section = pathname.split('/')[3] ?? ''
  const go = (id: string) => {
    onNavigate?.()
    router.push(section ? `/companies/${id}/${section}` : `/companies/${id}`)
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-control px-1.5 py-1.5 text-left transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-sidebar-accent"
          aria-label="会社を切り替える"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-primary text-primary-foreground">
            <Buildings size={16} weight="fill" />
          </span>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-sm font-semibold">{current.name}</span>
            <span className="block text-xs text-muted-foreground">{role ? roleLabel(role) : ''}</span>
          </span>
          <CaretUpDown size={14} className="shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>会社</DropdownMenuLabel>
        <DropdownMenuGroup>
          {(companies.data ?? [current]).map((c) => (
            <DropdownMenuItem key={c.id} onSelect={() => c.id !== companyId && go(c.id)}>
              <Buildings />
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              {c.id === companyId && <Check className="!text-foreground" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {/* Only for those the server lets create a company (its operators). */}
        {offersCompanyCreation(user) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                onNavigate?.()
                router.push('/companies/new')
              }}
            >
              <Plus />
              新しい会社を作成
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function UserMenu() {
  const router = useRouter()
  const { user, signOut } = useAuth()
  const { theme, setTheme } = useTheme()
  if (!user) return null
  const display = user.name || user.email

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-control px-1.5 py-1.5 text-left transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-sidebar-accent"
          aria-label="アカウントメニュー"
        >
          <Avatar name={display} seed={user.id} />
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-sm font-medium">{display}</span>
            <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
          </span>
          <CaretUpDown size={14} className="shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-60">
        <DropdownMenuLabel>表示テーマ</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="system">
            <Desktop />
            システムに合わせる
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="light">
            <Sun />
            ライト
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon />
            ダーク
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={async () => {
            if (await signOut()) router.replace('/login')
          }}
        >
          <SignOut />
          ログアウト
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
