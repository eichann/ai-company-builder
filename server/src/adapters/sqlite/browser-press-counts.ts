/** The browser's half of ports/press-counts.ts: SELECTs only, the people counted inside the statement. */
import type Database from 'better-sqlite3'
import type { BrowserPressCounts, PressedSkill } from '../../ports/press-counts'

/** A Skill's first approval on record: the number a department's Skill is told by, instead of its folder. */
const FIRST_APPROVAL = '(SELECT MIN(a.seq) FROM browser_skill_approvals a WHERE a.company_id = f.company_id AND a.skill_path = f.skill) AS first_approval'

interface SendRow { skill: string; first_approval: number | null; declaration: string; send: number; count: number; people: number }
const sendOf = (r: SendRow) => ({ skill: { path: r.skill, firstApproval: r.first_approval }, declaration: r.declaration, send: r.send, count: r.count, people: r.people })
const skillOf = (r: { skill: string | null; first_approval: number | null }): PressedSkill | null => (r.skill === null ? null : { path: r.skill, firstApproval: r.first_approval })

/** `dayOf`: the company's day of an instant (shared/core/company-day.ts), so no statement cuts a day in UTC. */
export function sqliteBrowserPressCounts(conn: Database.Database, dayOf: (at: string) => string | null): BrowserPressCounts {
  conn.function('acb_company_day', { deterministic: true }, (at: unknown) => (typeof at === 'string' ? dayOf(at) : null))
  // One row per send, person and day, never read out of the statement itself. A press counts whatever became of it.
  const PERSON_DAYS = `
    SELECT f.company_id AS company_id, f.skill AS skill, f.declaration_hash AS declaration, p.frame_idx AS send,
      p.pressed_by AS person, acb_company_day(p.pressed_at) AS day, COUNT(*) AS n
    FROM browser_frame_presses p JOIN browser_frame_runs f ON f.company_id = p.company_id AND f.id = p.run_id
    WHERE p.company_id = ? AND p.pressed_by IS NOT NULL AND p.pressed_at >= ? AND f.skill IS NOT NULL
    GROUP BY 1, 2, 3, 4, 5, 6`
  return {
    sends(companyId, since) {
      const rows = conn.prepare(`
        SELECT f.skill, ${FIRST_APPROVAL}, f.declaration, f.send, SUM(f.n) AS count, COUNT(DISTINCT f.person) AS people,
          COUNT(CASE WHEN f.n = 1 THEN 1 END) AS single_days, COUNT(CASE WHEN f.n > 1 THEN 1 END) AS several_days
        FROM (${PERSON_DAYS}) f GROUP BY f.skill, f.declaration, f.send ORDER BY f.skill, f.declaration, f.send`)
        .all(companyId, since) as Array<SendRow & { single_days: number; several_days: number }>
      return rows.map(r => ({ ...sendOf(r), singleDays: r.single_days, severalDays: r.several_days }))
    },
    sendDays(companyId, since) {
      const rows = conn.prepare(`
        SELECT f.skill, ${FIRST_APPROVAL}, f.declaration, f.send, f.day, SUM(f.n) AS count, COUNT(DISTINCT f.person) AS people
        FROM (${PERSON_DAYS}) f WHERE f.day IS NOT NULL GROUP BY f.skill, f.declaration, f.send, f.day ORDER BY f.skill, f.declaration, f.send, f.day`)
        .all(companyId, since) as Array<SendRow & { day: string }>
      return rows.map(r => ({ ...sendOf(r), day: r.day }))
    },
    startCards(companyId, since) {
      const rows = conn.prepare(`
        SELECT f.skill, ${FIRST_APPROVAL}, COUNT(*) AS count, COUNT(DISTINCT f.user_id) AS people
        FROM browser_frame_runs f WHERE f.company_id = ? AND f.approval = 'card' AND f.approved_at >= ?
        GROUP BY f.skill ORDER BY f.skill`)
        .all(companyId, since) as Array<{ skill: string | null; first_approval: number | null; count: number; people: number }>
      return rows.map(r => ({ skill: skillOf(r), count: r.count, people: r.people }))
    },
    applications(companyId, since) {
      // One press may cover several applications (`press_batch`): counted once as a press, each as an application.
      const rows = conn.prepare(`
        SELECT f.skill, ${FIRST_APPROVAL}, f.list, COUNT(DISTINCT f.press) AS count, COUNT(*) AS applications, COUNT(DISTINCT f.person) AS people
        FROM (SELECT q.company_id AS company_id, s.skill AS skill, c.list_approval_seq IS NOT NULL AS list,
            COALESCE(q.press_batch, q.id) AS press, q.pressed_by AS person
          FROM browser_requests q
          LEFT JOIN browser_frame_runs s ON s.company_id = q.company_id AND s.id = q.sending_run_id
          LEFT JOIN browser_request_cards c ON c.company_id = q.company_id AND c.token_hash = q.press_token_hash
          WHERE q.company_id = ? AND q.pressed_by IS NOT NULL AND q.pressed_at >= ?) f
        GROUP BY f.skill, f.list ORDER BY f.skill, f.list`)
        .all(companyId, since) as Array<{ skill: string | null; first_approval: number | null; list: number; count: number; applications: number; people: number }>
      return rows.map(r => ({ skill: skillOf(r), list: r.list === 1, count: r.count, applications: r.applications, people: r.people }))
    },
  }
}
