// The browser show/ module's access to the main process (src/shared/ipc/electron-api.ts): small ports, each function taking
// its port last.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { ShowExampleCall } from '../../../shared/browser-show/example-card'

/** 「手順ができました」's access: the person's press, and the request's state when the card is drawn again. */
export type CompanySkillPort = ElectronPort<'makeCompanySkill' | 'companySkillState'>

export function makeCompanySkill(companyId: string, draftId: string, version: string, conversationId: string | null, port: CompanySkillPort = window.electronAPI) {
  return port.makeCompanySkill(companyId, draftId, version, conversationId)
}

export function companySkillState(companyId: string, draftId: string, version: string, conversationId: string | null, port: CompanySkillPort = window.electronAPI) {
  return port.companySkillState(companyId, draftId, version, conversationId)
}

/** 「やって見せてください」's access: the member's recording in this company, from this consultation's window. */
export type ShowExamplePort = ElectronPort<'showExample'>

export function showExample(companyId: string, conversationId: string | null, call: ShowExampleCall, port: ShowExamplePort = window.electronAPI) {
  return port.showExample(companyId, conversationId, call)
}

export function openBrowserSite(companyId: string, host: string, site: ElectronPort<'openBrowserSite'> = window.electronAPI) {
  return site.openBrowserSite(companyId, host)
}

/** Main says when a recording changed by itself (its window closed, the connection was lost). */
export function onRecordingChanged(listener: (change: { companyId: string }) => void, port: ElectronPort<'onBrowserChanged'> = window.electronAPI) {
  return port.onBrowserChanged(listener)
}
