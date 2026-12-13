// Opening a company folder lets the app's file operations reach it (appStore
// when a company is chosen, App.tsx when the last one is restored), as one
// small port over the IPC contract (src/shared/ipc/electron-api.ts).
import type { ElectronPort } from './electron-api'

/**
 * Registering a folder on this computer as one the app's file operations may
 * read and write: main answers nothing about a folder until it is registered.
 */
export type AllowedFolderWrites = ElectronPort<'registerAllowedRoot' | 'openCompanyFolder'>

/** False in a window without a main process behind it (preview pages): there is nothing to register with. */
export function canRegisterCompanyFolder(writes: Partial<AllowedFolderWrites> | undefined = window.electronAPI) {
  return !!writes?.registerAllowedRoot
}

/** A company folder made or picked just now (inside the folder the member chose in the dialog). */
export function registerCompanyFolder(folder: string, writes: AllowedFolderWrites = window.electronAPI) {
  return writes.registerAllowedRoot(folder)
}

/**
 * A company folder remembered on this computer, opened again: main opens it only for a company of the signed-in
 * account and only when the folder is that company's (security review 2026-12-13 #13).
 */
export function openCompanyFolder(companyId: string, folder: string, writes: AllowedFolderWrites = window.electronAPI) {
  return writes.openCompanyFolder(companyId, folder)
}
