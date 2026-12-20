/** The 任せた仕事 operations, one file each (operation.ts). A test matches this list with the folder's files. */
import worksList from './works-list'
import worksRequest from './works-request'
import worksConfirm from './works-confirm'
import worksDrop from './works-drop'
import worksStop from './works-stop'
import type { WorkOperation } from './operation'

export const WORK_OPERATIONS: readonly WorkOperation[] = [worksList, worksRequest, worksConfirm, worksDrop, worksStop] as unknown as WorkOperation[]
