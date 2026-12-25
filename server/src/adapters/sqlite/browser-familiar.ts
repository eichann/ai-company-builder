import type Database from 'better-sqlite3'
import type { BrowserFamiliarRepository, FreeSendMarkRow, FreeSendPermissionRow, SendShapeKey, SendShapeRow } from '../../ports/browser-familiar'

const MARK = 'approval_seq AS approvalSeq, frame_idx AS frameIdx, changing, undo_words AS undoWords, marked_by AS markedBy, marked_at AS markedAt'
const PERMISSION = `p.id, p.user_id AS userId, p.device_id AS deviceId, p.approval_seq AS approvalSeq, p.frame_idx AS frameIdx, p.marked_at AS markedAt,
  p.same_mark AS sameMark, p.granted_at AS grantedAt, p.ended_at AS endedAt, p.end_reason AS endReason`
const OF_SHAPE = (t: string) => `${t}.user_id = ? AND ${t}.device_id = ? AND ${t}.approval_seq = ? AND ${t}.frame_idx = ? AND ${t}.same_mark = ?`
const shapeArgs = (k: SendShapeKey) => [k.userId, k.deviceId, k.approvalSeq, k.frameIdx, k.sameMark]

export function sqliteBrowserFamiliarRepository(conn: Database.Database, companyId: string): BrowserFamiliarRepository {
  return {
    mark(approvalSeq, frameIdx) {
      const r = conn.prepare(`SELECT ${MARK} FROM browser_send_free_marks WHERE company_id = ? AND approval_seq = ? AND frame_idx = ? AND ended_at IS NULL`)
        .get(companyId, approvalSeq, frameIdx) as (Omit<FreeSendMarkRow, 'changing'> & { changing: string }) | undefined
      return r ? { ...r, changing: JSON.parse(r.changing) as string[] } : null
    },
    insertMark(m) {
      conn.prepare(`INSERT INTO browser_send_free_marks (company_id, approval_seq, frame_idx, changing, undo_words, in_house, no_money, marked_by, marked_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)`)
        .run(companyId, m.approvalSeq, m.frameIdx, JSON.stringify(m.changing), m.undoWords, m.markedBy, m.markedAt)
    },
    endMark(approvalSeq, frameIdx, by, at) {
      return conn.prepare('UPDATE browser_send_free_marks SET ended_by = ?, ended_at = ? WHERE company_id = ? AND approval_seq = ? AND frame_idx = ? AND ended_at IS NULL')
        .run(by, at, companyId, approvalSeq, frameIdx).changes === 1
    },
    permission(key) {
      return (conn.prepare(`SELECT ${PERMISSION} FROM browser_send_free_permissions p JOIN browser_send_free_marks m ON m.company_id = p.company_id AND m.approval_seq = p.approval_seq
        AND m.frame_idx = p.frame_idx AND m.marked_at = p.marked_at AND m.ended_at IS NULL WHERE p.company_id = ? AND p.ended_at IS NULL AND ${OF_SHAPE('p')}`)
        .get(companyId, ...shapeArgs(key)) as FreeSendPermissionRow | undefined) ?? null
    },
    permissionById(id) {
      return (conn.prepare(`SELECT ${PERMISSION} FROM browser_send_free_permissions p WHERE p.company_id = ? AND p.id = ?`).get(companyId, id) as FreeSendPermissionRow | undefined) ?? null
    },
    permissionsOf(key) {
      return conn.prepare(`SELECT ${PERMISSION} FROM browser_send_free_permissions p WHERE p.company_id = ? AND ${OF_SHAPE('p')} ORDER BY p.granted_at`)
        .all(companyId, ...shapeArgs(key)) as FreeSendPermissionRow[]
    },
    livePermissionsOf(userId) {
      return conn.prepare(`SELECT ${PERMISSION} FROM browser_send_free_permissions p JOIN browser_send_free_marks m ON m.company_id = p.company_id AND m.approval_seq = p.approval_seq
        AND m.frame_idx = p.frame_idx AND m.marked_at = p.marked_at AND m.ended_at IS NULL WHERE p.company_id = ? AND p.user_id = ? AND p.ended_at IS NULL ORDER BY p.granted_at`)
        .all(companyId, userId) as FreeSendPermissionRow[]
    },
    insertPermission(p, declined) {
      conn.prepare(`INSERT INTO browser_send_free_permissions (company_id, id, user_id, device_id, approval_seq, frame_idx, same_mark, marked_at, granted_at, ended_at, end_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, p.id, ...shapeArgs(p), p.markedAt, p.grantedAt, declined ? p.grantedAt : null, declined ? 'declined' : null)
    },
    endPermission(id, at, reason) {
      return conn.prepare('UPDATE browser_send_free_permissions SET ended_at = ?, end_reason = ? WHERE company_id = ? AND id = ? AND ended_at IS NULL')
        .run(at, reason, companyId, id).changes === 1
    },
    sender(runId, seq) {
      return (conn.prepare(`SELECT r.user_id AS userId FROM browser_frame_writes w JOIN browser_frame_runs r ON r.company_id = w.company_id AND r.id = w.run_id
        WHERE w.company_id = ? AND w.run_id = ? AND w.seq = ?`).get(companyId, runId, seq) as { userId: string } | undefined)?.userId ?? null
    },
    insertWrong(w) {
      conn.prepare('INSERT INTO browser_send_wrongs (company_id, run_id, seq, said, said_by, said_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
        .run(companyId, w.runId, w.seq, w.said, w.saidBy, w.saidAt)
    },
    lastWrong(key) {
      return (conn.prepare(`SELECT max(w.said_at) AS at FROM browser_send_wrongs w JOIN browser_send_shapes s ON s.company_id = w.company_id AND s.run_id = w.run_id AND s.seq = w.seq
        WHERE w.company_id = ? AND ${OF_SHAPE('s')}`).get(companyId, ...shapeArgs(key)) as { at: string | null }).at
    },
    lastFree(key) {
      return (conn.prepare(`SELECT max(s.recorded_at) AS at FROM browser_send_shapes s WHERE s.company_id = ? AND s.how = 'free' AND ${OF_SHAPE('s')}`)
        .get(companyId, ...shapeArgs(key)) as { at: string | null }).at
    },
    freeSince(userId, since) {
      return (conn.prepare(`SELECT count(*) AS n FROM browser_send_shapes WHERE company_id = ? AND user_id = ? AND how = 'free' AND recorded_at > ?`)
        .get(companyId, userId, since) as { n: number }).n
    },
    shape(runId, seq) {
      return (conn.prepare(`SELECT run_id AS runId, seq, user_id AS userId, device_id AS deviceId, approval_seq AS approvalSeq, frame_idx AS frameIdx, how, permission_id AS permissionId,
        ask_id AS askId, same_mark AS sameMark, whole_mark AS wholeMark, recorded_at AS recordedAt FROM browser_send_shapes WHERE company_id = ? AND run_id = ? AND seq = ?`)
        .get(companyId, runId, seq) as SendShapeRow | undefined) ?? null
    },
    insertShape(s) {
      conn.prepare(`INSERT INTO browser_send_shapes (company_id, run_id, seq, user_id, device_id, approval_seq, frame_idx, same_mark, how, permission_id, ask_id, whole_mark, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, s.runId, s.seq, ...shapeArgs(s), s.how, s.permissionId, s.askId, s.wholeMark, s.recordedAt)
    },
    pressedSends(key) {
      return conn.prepare(`SELECT s.recorded_at AS at, s.how, w.state FROM browser_send_shapes s
        JOIN browser_frame_writes w ON w.company_id = s.company_id AND w.run_id = s.run_id AND w.seq = s.seq
        WHERE s.company_id = ? AND s.how <> 'free' AND ${OF_SHAPE('s')} ORDER BY s.recorded_at`).all(companyId, ...shapeArgs(key)) as ReturnType<BrowserFamiliarRepository['pressedSends']>
    },
    sentWhole(userId, deviceId, wholeMark) {
      return conn.prepare(`SELECT 1 FROM browser_send_shapes s JOIN browser_frame_writes w ON w.company_id = s.company_id AND w.run_id = s.run_id AND w.seq = s.seq
        WHERE s.company_id = ? AND s.user_id = ? AND s.device_id = ? AND s.whole_mark = ? AND w.state <> 'not_sent' LIMIT 1`).get(companyId, userId, deviceId, wholeMark) !== undefined
    },
    requestUsed(userId, askId, runId) {
      return conn.prepare(`SELECT 1 FROM browser_send_shapes WHERE company_id = ? AND how = 'free' AND ((user_id = ? AND ask_id = ?) OR run_id = ?) LIMIT 1`)
        .get(companyId, userId, askId, runId) !== undefined
    },
  }
}
