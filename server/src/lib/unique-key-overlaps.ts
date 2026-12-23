import { logCode, logId, logWarn } from './error-log'

/**
 * Records sharing a key that was already the type's (made while an older server ran): they stay readable and
 * changeable, the oldest holds the key; the operator is told which (ids and counts only).
 */
export function reportUniqueOverlaps(companyId: string, overlaps: ReadonlyArray<{ type: string; key: string; recordIds: string[] }>): void {
  for (const o of overlaps) {
    logWarn('records', 'records share a unique key', {
      company: logId(companyId), type: logCode(o.type), key: logCode(o.key), count: o.recordIds.length,
      records: logId(o.recordIds.slice(0, OVERLAP_IDS_LOGGED).join('+')),
    })
  }
}

/** Ids per overlap in the log line (the count says the rest; the operator's rule-check lists them all). */
const OVERLAP_IDS_LOGGED = 20
