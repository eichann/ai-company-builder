// Screen types several renderer features share. Contract types (server API, IPC) are imported
// from shared/types and client/shared/ipc-contract.ts, and a name here never repeats one of them.
import type { Company } from '../../../shared/types'

/** A department as the screen shows it: a root folder of the company repository. */
export interface DepartmentConfig {
  id: string
  name: string
  folder: string
  icon: string
  color: string
  description: string
}

/** A root folder found in the company folder when it was set up on this computer. */
export interface DepartmentFolder {
  /** Not the server's department id: the old template id for its folder name, else the name in lower case. */
  id: string
  name: string
  path: string
  hasAgent: boolean
}

/** The company open in the app: the server's company plus where its folder is on this computer. */
export interface CompanyView extends Pick<Company, 'id' | 'name' | 'createdAt'> {
  /**
   * The company folder (a clone of the company repository) or, for a company without the
   * shared folder (`folderKind: 'none'`), its working folder: a plain folder on this PC.
   */
  rootPath: string
  /** As the server answered when the company was opened; absent = `git` (client/shared/company-folder.ts). */
  folderKind?: Company['folderKind']
  departments: DepartmentFolder[]
}

/**
 * Where the member's work goes, as 所属 answers it (tasks.md "Each member's affiliation"; worked out once by the
 * workspace's `affiliationPlaces`, read by the task list, the 案件 dialog and the Skill dialogs): `known` with the places to
 * choose from and, when 所属 gives one, the home among them (absent → the member is asked: they belong nowhere or 所属
 * could not be read — never 全社); `loading` while 所属 or the departments are read (a failed department read waits too:
 * no department known is not "none"); `company` only when the company is known to have no department at all — then the
 * company itself is the place.
 */
export type WhereWorkGoes<P> =
  | { state: 'loading' }
  | { state: 'known'; choices: readonly P[]; home?: P }
  | { state: 'company' }

