/**
 * The business operations: one file each, in this folder, listed here (tests/unit/door-paths.test.ts checks the
 * folder against the list). The released contract is written from this list (shared/types/operations-contract.json).
 */
import type { AnyOperation } from './operation'
import recordsQuery from './records-query'
import recordsGet from './records-get'
import recordsAct from './records-act'
import approvalsRequest from './approvals-request'

export const OPERATIONS: readonly AnyOperation[] = [recordsQuery, recordsGet, recordsAct, approvalsRequest]
