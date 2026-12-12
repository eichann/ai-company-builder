// 「管理する人に頼む」 in a company WITH the shared folder (approvals.md "Skills asked to be shared"), with the
// member's session:
//   skillAsk:state   what the Skill screen shows of a private Skill (may the member share it here? their request)
//   skillAsk:ask     the Skill's folder to the server, which fixes it as an approval for that place's checker
//   skillAsk:place   「承認して置く」: the fixed files fetched and checked against the hash the card showed, the
//                    approval sent with that hash, then exactly those files placed at the Skill's place (a Skill
//                    already there goes to .backups first); the next sync shares it.
// A working folder (no shared folder) is refused: it asks on the Skill shelf (ipc.ts).

import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { SHELF_LIMITS, outputLikePaths } from '../../../../shared/core/skill-shelf'
import type { ApprovalView, MySkillAsk } from '../../../../shared/types/approvals'
import { shelfPlaceOfSkillFolder, shelfVersionOf, SHELF_NOT_HERE_MESSAGE } from '../../../shared/skill-shelf'
import {
  SKILL_ASK_NOT_A_PLACE, SKILL_ASK_OFFLINE, SKILL_ASK_TOO_MUCH, SKILL_ASK_UNREADABLE, SKILL_PLACE_FAILED, SKILL_PLACE_MISMATCH, SKILL_PLACE_NO_FOLDER,
  SKILL_PLACE_NOT_DOWNLOADED, SKILL_PLACE_OFFLINE, skillAskOutputsText, verifySkillShareFiles, type SkillAskResult, type SkillAskState, type SkillPlaceResult,
} from '../../../shared/skill-asks'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { PathGuard } from '../ports'
import { sha256Hex } from './client'
import { moveToBackup, readSkillFolder } from './store'

export interface SkillAskIpcDeps {
  paths: PathGuard
  isWorkingFolder: (rootPath: string) => boolean
  /** The company of a company folder (its private-folders cache), or null. */
  companyOf: (rootPath: string) => string | null
  /** The sentence when the member may not share this Skill folder here (`skills:publish`'s own check), null when they may. */
  shareRefusal: (absPath: string) => Promise<string | null>
  /** Takes a Skill folder off this computer's private list (`.git/info/exclude`), so the next sync shares it. */
  makeShared: (rootPath: string, rel: string) => void
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  now?: () => Date
}

const APPROVAL = /^approval-[0-9a-z]{6,32}$/
const HASH = /^sha256:[0-9a-f]{64}$/

export function registerSkillAskIpc(ipc: IpcRegistrar, deps: SkillAskIpcDeps): void {
  const doFetch = deps.fetch ?? fetch

  /** One call with the session: its status and JSON, or null when the server could not be reached. */
  async function call(companyId: string, rest: string, method: 'GET' | 'POST', body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null } | null> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}${rest}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(120_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null }
    } catch {
      return null
    }
  }
  const refusalText = (r: { status: number; json: Record<string, unknown> | null }) =>
    typeof r.json?.error === 'string' && r.status < 500 ? r.json.error : `サーバーでエラーが起きました（HTTP ${r.status}）。`

  /** A Skill folder of a company folder at a place that takes Skills (the company's or a department's top). */
  function located(rootPath: string, skillPath: string): { root: string; skill: string; rel: string; companyId: string; place: string | null; name: string } | { error: string } {
    const root = deps.paths.validate(rootPath)
    const skill = deps.paths.validate(skillPath)
    if (deps.isWorkingFolder(root)) return { error: SHELF_NOT_HERE_MESSAGE }
    const companyId = deps.companyOf(root)
    if (!companyId) return { error: SKILL_PLACE_NO_FOLDER }
    const rel = path.relative(root, skill).split(path.sep).join('/')
    const place = shelfPlaceOfSkillFolder(rel)
    if (!place) return { error: SKILL_ASK_NOT_A_PLACE }
    return { root, skill, rel, companyId, place: place.departmentFolder, name: place.name }
  }

  ipc.handle('skillAsk:state', async (_, rootPath: string, skillPath: string): Promise<SkillAskState> => {
    try {
      const at = located(rootPath, skillPath)
      if ('error' in at) return { success: false, error: at.error }
      const mayShare = (await deps.shareRefusal(at.skill)) === null
      const r = await call(at.companyId, '/skill-asks', 'GET')
      const asks = r && r.status === 200 && Array.isArray((r.json?.data as { asks?: unknown } | undefined)?.asks) ? (r.json!.data as { asks: MySkillAsk[] }).asks : []
      const ask = asks.find(a => a.name === at.name && (a.place ?? null) === at.place) ?? null
      let changedSince = false
      if (ask && ask.state === 'pending') {
        const files = await readSkillFolder(at.skill)
        changedSince = !files || shelfVersionOf(files.map(f => ({ path: f.path, sha256: sha256Hex(f.bytes) })), sha256Hex) !== ask.version
      }
      return { success: true, mayShare, place: at.place, name: at.name, ask, changedSince }
    } catch (error) {
      console.error('Skill ask state error:', error instanceof Error ? error.message : 'unknown')
      return { success: false, error: SKILL_ASK_UNREADABLE }
    }
  })

  ipc.handle('skillAsk:ask', async (_, rootPath: string, skillPath: string): Promise<SkillAskResult> => {
    try {
      const at = located(rootPath, skillPath)
      if ('error' in at) return { success: false, error: at.error }
      const read = await readSkillFolder(at.skill)
      if (!read) return { success: false, error: SKILL_ASK_UNREADABLE }
      const outputs = outputLikePaths(read.map(f => f.path))
      if (outputs.length > 0) return { success: false, error: skillAskOutputsText(outputs) }
      if (read.length > SHELF_LIMITS.files || read.reduce((n, f) => n + f.bytes.length, 0) > SHELF_LIMITS.skillBytes) return { success: false, error: SKILL_ASK_TOO_MUCH }
      const r = await call(at.companyId, '/skill-asks', 'POST', { place: at.place, name: at.name, files: read.map(f => ({ path: f.path, base64: f.bytes.toString('base64') })) })
      if (!r) return { success: false, error: SKILL_ASK_OFFLINE }
      return r.status >= 200 && r.status < 300 ? { success: true } : { success: false, error: refusalText(r) }
    } catch (error) {
      console.error('Skill ask error:', error instanceof Error ? error.message : 'unknown')
      return { success: false, error: SKILL_ASK_UNREADABLE }
    }
  })

  ipc.handle('skillAsk:place', async (_, rootPath: string, approvalId: string, hash: string, reason: string): Promise<SkillPlaceResult> => {
    let approved = false
    try {
      if (typeof approvalId !== 'string' || !APPROVAL.test(approvalId) || typeof hash !== 'string' || !HASH.test(hash) || typeof reason !== 'string') {
        return { success: false, error: SKILL_PLACE_FAILED, approved }
      }
      const root = deps.paths.validate(rootPath)
      const companyId = deps.isWorkingFolder(root) ? null : deps.companyOf(root)
      if (!companyId) return { success: false, error: SKILL_PLACE_NO_FOLDER, approved }
      // 1. The fixed files, checked against the hash the card showed before anything is sent or written.
      const got = await call(companyId, `/skill-asks/${approvalId}/files`, 'GET')
      if (!got) return { success: false, error: SKILL_PLACE_OFFLINE, approved }
      if (got.status !== 200) return { success: false, error: refusalText(got), approved, code: typeof got.json?.code === 'string' ? got.json.code : null }
      const checked = verifySkillShareFiles(got.json?.data, { approvalId, hash }, sha256Hex, text => new Uint8Array(Buffer.from(text, 'base64')))
      if (!checked.ok) return { success: false, error: SKILL_PLACE_MISMATCH, approved }
      const rel = checked.place === null ? `.claude/skills/${checked.name}` : `${checked.place}/.claude/skills/${checked.name}`
      if (shelfPlaceOfSkillFolder(rel)?.name !== checked.name) return { success: false, error: SKILL_PLACE_MISMATCH, approved }
      const target = deps.paths.validate(path.join(root, rel))
      if (checked.place !== null && !fs.existsSync(path.join(root, checked.place))) return { success: false, error: SKILL_PLACE_NOT_DOWNLOADED, approved }
      // 2. The approval with that hash (already approved: placing again after a placement that failed).
      const view = await call(companyId, `/approvals/${approvalId}`, 'GET')
      const state = (view?.json?.data as { approval?: ApprovalView } | undefined)?.approval?.state
      if (state !== 'approved') {
        const r = await call(companyId, `/approvals/${approvalId}/approve`, 'POST', { hash, reason })
        if (!r) return { success: false, error: SKILL_PLACE_OFFLINE, approved }
        if (r.status !== 200) return { success: false, error: refusalText(r), approved, code: typeof r.json?.code === 'string' ? r.json.code : null }
      }
      approved = true
      // 3. Exactly those files, written beside the place in .backups (never synced), read back, then moved in.
      const staging = path.join(root, '.backups', `.skill-ask-${randomBytes(6).toString('hex')}`)
      fs.mkdirSync(staging, { recursive: true })
      try {
        for (const f of checked.files) {
          const abs = path.join(staging, ...f.path.split('/'))
          fs.mkdirSync(path.dirname(abs), { recursive: true })
          fs.writeFileSync(abs, f.bytes, { flag: 'wx' })
        }
        const back = await readSkillFolder(staging)
        if (!back || shelfVersionOf(back.map(f => ({ path: f.path, sha256: sha256Hex(f.bytes) })), sha256Hex) !== checked.version) {
          return { success: false, error: SKILL_PLACE_FAILED, approved }
        }
        if (fs.existsSync(target)) {
          const kept = moveToBackup(root, 'skill_ask_replaced', [rel], deps.now?.() ?? new Date())
          if (kept === 'backups') return { success: false, error: SKILL_PLACE_FAILED, approved }
        }
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.renameSync(staging, target)
      } finally {
        fs.rmSync(staging, { recursive: true, force: true })
      }
      if (fs.existsSync(path.join(root, '.git'))) deps.makeShared(root, `${rel}/`)
      return { success: true }
    } catch (error) {
      console.error('Skill place error:', error instanceof Error ? error.message : 'unknown')
      return { success: false, error: SKILL_PLACE_FAILED, approved }
    }
  })
}
