// The browser show/ module's access to the main process (src/shared/ipc/electron-api.ts): small ports, each function taking
// its port last.
import type { ElectronPort } from '../../shared/ipc/electron-api'

/** 「手順ができました」's access: the person's press, and the request's state when the card is drawn again. */
export type CompanySkillPort = ElectronPort<'makeCompanySkill' | 'companySkillState'>

export function makeCompanySkill(companyId: string, draftId: string, version: string, port: CompanySkillPort = window.electronAPI) {
  return port.makeCompanySkill(companyId, draftId, version)
}

export function companySkillState(companyId: string, draftId: string, port: CompanySkillPort = window.electronAPI) {
  return port.companySkillState(companyId, draftId)
}
