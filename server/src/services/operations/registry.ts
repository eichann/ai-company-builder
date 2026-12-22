/**
 * The business operations: one file each, in this folder, listed here (tests/unit/door-paths.test.ts checks the
 * folder against the list). The released contract is written from this list (shared/types/operations-contract.json).
 */
import type { AnyOperation } from './operation'
import recordsQuery from './records-query'
import recordsGet from './records-get'
import recordsMadeFiles from './records-made_files'
import recordsAct from './records-act'
import approvalsRequest from './approvals-request'
import recordsCount from './records-count'
import recordsSum from './records-sum'
import peopleNames from './people-names'
import meRoles from './me-roles'
import recordsCreate from './records-create'
import worksList from './works-list'
import worksRequest from './works-request'
import worksConfirm from './works-confirm'
import worksDrop from './works-drop'
import worksStop from './works-stop'
import computeRun from './compute-run'
import worksContinue from './works-continue'
import recordsLinked from './records-linked'
import mePerson from './me-person'
import approvalsStatus from './approvals-status'
import runsStart from './runs-start'
import runsList from './runs-list'
import recordsRequestOk from './records-request_ok'
import recordsOkStatus from './records-ok_status'
import recordsOkNeeded from './records-ok_needed'
import mailMessages from './mail-messages'
import mailThread from './mail-thread'

export const OPERATIONS: readonly AnyOperation[] = [recordsQuery, recordsGet, recordsAct, approvalsRequest, recordsCount, recordsSum, peopleNames, meRoles, recordsCreate, computeRun, recordsLinked, mePerson, approvalsStatus, worksList, worksRequest, worksConfirm, worksDrop, worksStop, worksContinue, mailMessages, mailThread, runsStart, runsList, recordsMadeFiles, recordsOkNeeded, recordsRequestOk, recordsOkStatus]
