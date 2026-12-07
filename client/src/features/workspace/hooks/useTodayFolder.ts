import { useCallback, useSyncExternalStore } from 'react'
import type { DepartmentConfig } from '../../../types'
import { ensureTodayFolder, todayFolderCandidates, todayFolderDepartment, todayFolderPath, usableTodayFolderShape, type TodayFolderChoice } from '../../../../shared/today-folder'
import { todayFolderSetting } from '../../../shared/lib/todayFolderSetting'
import { getMyDepartmentIds, todayFolderFs } from '../api'

export interface TodayFolder extends TodayFolderChoice<DepartmentConfig> {
  /** The departments it may be in (downloaded here), for AI に任せること's choice. */
  choices: DepartmentConfig[]
  chosenId: string | null
  /** What おまかせ uses (the first 所属 department downloaded here). */
  defaultDepartment: DepartmentConfig | null
  /** The departments the member belongs to (所属); null = not known (offline, an older server). */
  myDepartmentIds: readonly string[] | null
  choose: (departmentId: string | null) => void
  /** The member's shape (「フォルダの分け方」); null = the standard. */
  shape: string | null
  /** Saves the shape (null = the standard). Throws when it cannot be saved. */
  chooseShape: (shape: string | null) => void
  /** Today's folder in the member's shape, when today already has a folder of another shape (it is kept until tomorrow). */
  waitingFolder: () => string | null
  /** Today's folder (company path) at this moment; null = no department downloaded. */
  folderNow: () => string | null
  /** Makes today's folder when missing: its company path, or the reason in words. */
  ensure: () => Promise<{ folder: string; department: DepartmentConfig } | { error: string }>
}

// 所属, read once per company while the app runs (null = not known: offline, an older server).
const membership = new Map<string, readonly string[] | null>()
const asked = new Set<string>()
const membershipListeners = new Set<() => void>()
function subscribeMembership(companyId: string | undefined, listener: () => void) {
  membershipListeners.add(listener)
  if (companyId && !asked.has(companyId)) {
    asked.add(companyId)
    const settle = (ids: readonly string[] | null) => { membership.set(companyId, ids); membershipListeners.forEach(fn => fn()) }
    void Promise.resolve().then(() => getMyDepartmentIds(companyId))
      .then(r => settle(r?.success && Array.isArray(r.departmentIds) ? r.departmentIds : null), () => settle(null))
  }
  return () => { membershipListeners.delete(listener) }
}

// Today's folder already there (todayFolderCandidates), looked up once per planned path; making a folder (ensure)
// records its answer and forgets the others, and coming back to the window looks again (another window, or the AI,
// may have made one meanwhile).
const existingFolders = new Map<string, string | null>()
const lookedUp = new Set<string>()
const existingListeners = new Set<() => void>()
const activeLookups = new Map<string, () => Promise<string | null>>()
const notifyExisting = () => existingListeners.forEach(fn => fn())
function lookUp(key: string, find: () => Promise<string | null>) {
  lookedUp.add(key)
  void find().then(folder => {
    if (existingFolders.get(key) === folder && existingFolders.has(key)) return
    existingFolders.set(key, folder)
    notifyExisting()
  }, () => undefined)
}
function subscribeExisting(key: string, find: () => Promise<string | null>, listener: () => void) {
  existingListeners.add(listener)
  if (key) {
    activeLookups.set(key, find)
    if (!lookedUp.has(key)) lookUp(key, find)
  }
  return () => {
    existingListeners.delete(listener)
    if (key && activeLookups.get(key) === find) activeLookups.delete(key)
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    lookedUp.clear()
    for (const [key, find] of activeLookups) lookUp(key, find)
  })
}

/** The member's 今日のフォルダ in this company (client/shared/today-folder.ts): which department, and making it. */
export function useTodayFolder(
  companyId: string | undefined,
  rootPath: string | undefined,
  departments: DepartmentConfig[],
  isDownloaded: (folder: string) => boolean,
): TodayFolder {
  const chosenId = useSyncExternalStore(todayFolderSetting.subscribe, () => (companyId ? todayFolderSetting.get(companyId) : null))
  const subscribe = useCallback((listener: () => void) => subscribeMembership(companyId, listener), [companyId])
  const myDepartmentIds = useSyncExternalStore(subscribe, () => (companyId ? membership.get(companyId) ?? null : null))
  const choice = todayFolderDepartment({ departments, chosenId, myDepartmentIds, isDownloaded })
  const department = choice.department
  const choose = useCallback((id: string | null) => { if (companyId) todayFolderSetting.set(companyId, id) }, [companyId])
  const shape = useSyncExternalStore(todayFolderSetting.subscribe, () => (companyId ? todayFolderSetting.getShape(companyId) : null))
  const previousShape = useSyncExternalStore(todayFolderSetting.subscribe, () => (companyId ? todayFolderSetting.getPreviousShape(companyId) : null))
  const chooseShape = useCallback((value: string | null) => { if (companyId) todayFolderSetting.setShape(companyId, value) }, [companyId])
  // A folder of today that is already there in another shape (one this member used before, or the old
  // standard): kept for the rest of the day, so a day's files are never split (todayFolderCandidates).
  const findExisting = useCallback(async (now: number): Promise<string | null> => {
    if (!department || !rootPath) return null
    const fs = todayFolderFs()
    for (const folder of todayFolderCandidates(department.folder, now, { shape, previousShape })) {
      try { if (await fs.exists(`${rootPath}/${folder}`)) return folder } catch { /* not there */ }
    }
    return null
  }, [department, rootPath, shape, previousShape])
  const planned = department ? todayFolderPath(department.folder, Date.now(), { shape }) : null
  const existingKey = planned && rootPath ? `${rootPath}\n${planned}` : ''
  const subscribeToExisting = useCallback(
    (listener: () => void) => subscribeExisting(existingKey, () => findExisting(Date.now()), listener),
    [existingKey, findExisting],
  )
  const existing = useSyncExternalStore(subscribeToExisting, () => (existingKey ? existingFolders.get(existingKey) ?? null : null))
  const folderNow = useCallback(() => {
    if (!department) return null
    const now = todayFolderPath(department.folder, Date.now(), { shape })
    return now === planned && existing ? existing : now
  }, [department, shape, planned, existing])
  const waitingFolder = useCallback(() => {
    if (!department) return null
    const now = todayFolderPath(department.folder, Date.now(), { shape })
    return now === planned && existing && existing !== now ? now : null
  }, [department, shape, planned, existing])
  const ensure = useCallback(async () => {
    if (!department || !rootPath) return { error: 'このPCにダウンロードしている部署がないため、今日のフォルダを作れません。設定でダウンロードしてください。' }
    const now = Date.now()
    const plannedNow = todayFolderPath(department.folder, now, { shape })
    const folder = await findExisting(now) ?? plannedNow
    const abs = await ensureTodayFolder(rootPath, folder, todayFolderFs())
    // What is on disk changed: this shape's answer is known, every other one is looked up again when read.
    const key = `${rootPath}\n${plannedNow}`
    for (const other of [...lookedUp]) if (other !== key) { lookedUp.delete(other); existingFolders.delete(other) }
    lookedUp.add(key)
    existingFolders.set(key, abs ? folder : null)
    notifyExisting()
    return abs ? { folder, department } : { error: '今日のフォルダを作れませんでした。もう一度試してください。' }
  }, [department, rootPath, shape, findExisting])
  const defaultDepartment = choice.chosen ? todayFolderDepartment({ departments, chosenId: null, myDepartmentIds, isDownloaded }).department : department
  return { ...choice, defaultDepartment, myDepartmentIds, choices: departments.filter(d => d.folder && isDownloaded(d.folder)), chosenId, choose, shape: shape && usableTodayFolderShape(shape) === shape.normalize('NFC') ? shape : null, chooseShape, waitingFolder, folderNow, ensure }
}
