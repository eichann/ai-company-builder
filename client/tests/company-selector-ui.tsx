/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the company selector (choosing a company and setting its
// folder up), with the preload API faked. Query:
//   ?companies=empty|error   the member's company list
//   ?folder=empty|clone|refuse|upload|offline   what main says the chosen folder is
//   ?folderAfter=empty|clone|…  what main says from the second look on (the place changed while the screen was open)
//   ?hold=N                  the Nth look at a folder waits for window.__acbCompany.release() (a slow check) and then refuses it
//   ?depts=0                 the company has no departments (no picker); ?depts=fail the list cannot be read
//   ?pick=cancel             the folder dialog is cancelled
//   ?setup=fail|manual       the download fails / waits for window.__acbCompany.finishSetup()
//   ?companies=one           the member belongs to one company (its join screen shows without the list)
//   ?mine=d1,d2              the departments the member belongs to (所属); none by default
//   ?create=no|yes           the server's canCreateCompany for this account (absent by default: an older server)
//   ?kind=none               阿部商店 has no shared company folder (folderKind none); ?working=fail main refuses its folder
//   ?theme=dark              dark mode
//   ?choose=c2               switched to from the title bar (appStore companyToChoose): 山田工務店 starts chosen
//   ?manual=1                the user manual's fictional names (client/tests/manual/scenes.ts): 検証A社 and 検証B社,
//                            山田 太郎 (a member who may not create a company unless ?create=yes), departments
//                            営業部・総務部・企画部, folders under /Users/yamada/AI Company Builder; the other parameters still apply
// Calls the page made are in window.__acbCompany.calls; the opened company is
// shown under 「開いた会社」.
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { CompanySelector } from '../src/features/company/components/CompanySelector'
import { useAppStore } from '../src/stores/appStore'
import { useAuthStore } from '../src/stores/authStore'
import type { CompanyInfo, DepartmentInfo, DirectoryEntry } from '../shared/ipc-contract'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { screenPath } from '../shared/pc-path'

const params = new URLSearchParams(location.search)
const MANUAL = params.get('manual') === '1'
const [FIRST, SECOND] = MANUAL ? ['検証A社', '検証B社'] : ['阿部商店', '山田工務店']
const HOME = MANUAL ? '/Users/yamada' : '/Users/demo'
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const calls: unknown[][] = []
const progress = emitter<{ repoPath: string; receivedBytes: number }>()
let finishSetup: (() => void) | null = null
let releaseHeld: (() => void) | null = null
let looks = 0
;(window as unknown as { __acbCompany: unknown }).__acbCompany = {
  calls,
  progress: (receivedBytes: number) => progress.emit({ repoPath: '', receivedBytes }),
  finishSetup: () => finishSetup?.(),
  release: () => releaseHeld?.(),
  get listening() { return progress.size },
}

const company = (id: string, name: string, role: string): CompanyInfo => ({
  id, name, role, slug: id, ownerId: 'u1', repoPath: null, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
  ...(id === 'c1' && params.get('kind') === 'none' ? { folderKind: 'none' as const } : {}),
})
const department = (id: string, name: string, folder: string): DepartmentInfo => ({
  id, name, folder, companyId: 'c1', parentId: null, nameEn: null, icon: '', color: '', description: null, sortOrder: 0, isActive: true, createdAt: '', updatedAt: '',
})
const entry = (folder: string, name: string, isDirectory = true): DirectoryEntry => ({ name, isDirectory, path: screenPath(`${folder}/${name}`) })

const companies = params.get('companies') === 'empty' ? []
  : params.get('companies') === 'one' ? [company('c1', FIRST, 'member')]
    : [company('c1', FIRST, MANUAL ? 'member' : 'owner'), company('c2', SECOND, 'member')]
const decisions = {
  empty: { action: 'firstSetup' as const },
  clone: { action: 'existingClone' as const },
  upload: { action: 'uploadExisting' as const },
  refuse: { action: 'refuse' as const, reason: 'otherRemote' as const, message: '別の会社のフォルダです。' },
}
const folder = params.get('folder') ?? 'empty'

useAuthStore.setState({
  user: {
    id: 'u1', email: MANUAL ? 'yamada@example.com' : 'demo@example.com', name: MANUAL ? '山田 太郎' : '阿部', image: null, emailVerified: true,
    // The manual's member may not create a company (operators do): no 「新しい会社を作成」.
    ...(params.has('create') ? { canCreateCompany: params.get('create') === 'yes' } : MANUAL ? { canCreateCompany: false } : {}),
  },
  signOut: async () => { calls.push(['signOut']) },
})

if (params.get('choose')) useAppStore.setState({ companyToChoose: params.get('choose') })

installElectronAPI({
  getServerUrl: async () => (MANUAL ? 'https://kensho-a.acb-cloud.example' : 'https://acb.example.com'),
  getCompanies: async () => {
    calls.push(['getCompanies'])
    return params.get('companies') === 'error' ? { success: false, error: '会社の一覧を読めませんでした' } : { success: true, data: companies }
  },
  createCompany: async name => {
    calls.push(['createCompany', name])
    return name === '失敗' ? { success: false, error: '作成できませんでした' } : { success: true, data: company('c9', name, 'owner') }
  },
  selectDirectory: async () => {
    calls.push(['selectDirectory'])
    return params.get('pick') === 'cancel' ? null : screenPath(MANUAL ? `${HOME}/AI Company Builder` : `${HOME}/作業`)
  },
  gitInspectCompanyFolder: async (path, companyId) => {
    calls.push(['gitInspectCompanyFolder', path, companyId])
    looks++
    if (String(looks) === params.get('hold')) {
      await new Promise<void>(resolve => { releaseHeld = resolve })
      return { success: true, decision: decisions.refuse }
    }
    const answer = looks > 1 && params.get('folderAfter') ? params.get('folderAfter')! : folder
    if (answer === 'offline') return { success: false, error: 'オフラインです' }
    return { success: true, decision: decisions[answer as keyof typeof decisions] }
  },
  getDepartments: async companyId => {
    calls.push(['getDepartments', companyId])
    if (params.get('depts') === '0') return { success: true, data: [] }
    if (params.get('depts') === 'fail') return { success: false, error: 'offline' }
    return { success: true, data: MANUAL
      ? [department('d1', '営業部', '営業部'), department('d2', '総務部', '総務部'), department('d3', '企画部', '企画部')]
      : [department('d1', '営業部', '営業部'), department('d2', '開発', 'development'), department('d3', '入れ子', '営業部/東京')] }
  },
  getMyDepartments: async companyId => {
    calls.push(['getMyDepartments', companyId])
    const mine = params.get('mine')
    return { success: true, departmentIds: mine ? mine.split(',') : [] }
  },
  getDefaultParentFolder: async () => {
    calls.push(['getDefaultParentFolder'])
    return { success: true, folder: screenPath(`${HOME}/AI Company Builder`) }
  },
  createDirectory: async path => { calls.push(['createDirectory', path]); return true },
  openWorkingFolder: async (path, companyId) => {
    calls.push(['openWorkingFolder', path, companyId])
    return params.get('working') === 'fail' ? { success: false, error: 'このフォルダは使えません。' } : { success: true }
  },
  gitSetupCompanyRemote: async (path, companyId, selected) => {
    calls.push(['gitSetupCompanyRemote', path, companyId, selected ?? null])
    if (params.get('setup') === 'manual') await new Promise<void>(resolve => { finishSetup = resolve })
    if (params.get('setup') === 'fail') return { success: false, error: 'ダウンロードが途中で止まりました' }
    return { success: true }
  },
  onSetupProgress: callback => progress.subscribe(callback),
  readDirectory: async path => {
    calls.push(['readDirectory', path])
    return [entry(path, 'development'), entry(path, '営業部'), entry(path, '_archive'), entry(path, '.claude'), entry(path, 'README.md', false)]
  },
  exists: async path => path.endsWith('/development/AGENT.md'),
})

function OpenedCompany() {
  const current = useAppStore(s => s.currentCompany)
  if (!current) return null
  const shown = { id: current.id, name: current.name, rootPath: current.rootPath, ...(current.folderKind ? { folderKind: current.folderKind } : {}), departments: current.departments.map(d => `${d.id}:${d.name}:${d.hasAgent ? 'agent' : '-'}`) }
  return <pre role="status" aria-label="開いた会社" className="text-xs">{JSON.stringify(shown)}</pre>
}

function Preview() {
  return (
    <main className="h-screen flex flex-col">
      <div className="flex-1 min-h-0"><CompanySelector /></div>
      <OpenedCompany />
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
