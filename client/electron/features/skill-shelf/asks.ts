// 「管理する人に頼む」 in a company WITH the shared folder (approvals.md "Skills asked to be shared"), with the
// member's session:
//   skillAsk:state   what the Skill screen shows of a private Skill (may the member share it here? their request)
//   skillAsk:ask     the Skill's folder to the server, which fixes it as an approval for that place's checker
//   skillAsk:place   「承認して置く」: the fixed files fetched and bound to the hash the card showed (computed again
//                    from the bytes and the place), approved with that hash on the skill-asks route, exactly those
//                    files placed at the Skill's place with no link on the way (a Skill already there goes to
//                    .backups first), then told to the server as placed; the next sync shares it.
// A working folder (no shared folder) is refused: it asks on the Skill shelf (ipc.ts).

import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { SHELF_LIMITS, outputLikePaths } from '../../../../shared/core/skill-shelf'
import { skillShareShowProblem, skillShareShowText } from '../../../../shared/core/approvals'
import type { MySkillAsk } from '../../../../shared/types/approvals'
import { shelfPlaceOfSkillFolder, shelfVersionOf, SHELF_NOT_HERE_MESSAGE } from '../../../shared/skill-shelf'
import {
  SKILL_ASK_LINKED, SKILL_ASK_NOT_A_PLACE, SKILL_ASK_OFFLINE, SKILL_ASK_TOO_MUCH, SKILL_ASK_UNREADABLE, SKILL_PLACE_FAILED, SKILL_PLACE_MISMATCH, SKILL_PLACE_NO_FOLDER,
  SKILL_PLACE_LINKED, SKILL_PLACE_NOT_DOWNLOADED, SKILL_PLACE_OFFLINE, skillAskOutputsText, verifySkillShareFiles, type SkillAskResult, type SkillAskState, type SkillPlaceResult,
} from '../../../shared/skill-asks'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { PathGuard } from '../ports'
import { sha256Hex } from './client'
import { moveToBackup, readSkillFolder, readSkillFolderBound } from './store'
import { HARD_LINK_MESSAGE, MOVED_MESSAGE } from '../../verified-files'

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
  const codeOf = (r: { json: Record<string, unknown> | null }) => (typeof r.json?.code === 'string' ? r.json.code : null)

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
    if (!noLinkOnTheWay(root, rel)) return { error: SKILL_ASK_LINKED }
    return { root, skill, rel, companyId, place: place.departmentFolder, name: place.name }
  }

  /**
   * The Skill's files, read where its place and name were decided: every step from the company folder a real folder
   * right before and after the read (a link would hand another place's Skill — Codex audit #12); null = a link or unread.
   */
  async function readAtPlace(at: { root: string; skill: string; rel: string }): Promise<Array<{ path: string; bytes: Buffer }> | null | { refused: string }> {
    if (!noLinkOnTheWay(at.root, at.rel)) return null
    let files: Array<{ path: string; bytes: Buffer }> | null
    try {
      files = await readSkillFolderBound(at.skill)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message === HARD_LINK_MESSAGE) return { refused: HARD_LINK_MESSAGE }
      if (message === MOVED_MESSAGE) return { refused: SKILL_ASK_LINKED }
      return null
    }
    return noLinkOnTheWay(at.root, at.rel) ? files : null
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
      const read = mayShare ? null : await readAtPlace(at)
      if (read && 'refused' in read) return { success: false, error: read.refused }
      const files = read
      if (!noLinkOnTheWay(at.root, at.rel)) return { success: false, error: SKILL_ASK_LINKED }
      if (ask && ask.state === 'pending') {
        changedSince = !files || shelfVersionOf(files.map(f => ({ path: f.path, sha256: sha256Hex(f.bytes) })), sha256Hex) !== ask.version
      }
      // Said at the ask button: the approver must be able to read every file in full (the server refuses it too).
      const unshown = files ? skillShareShowProblem(files) : null
      return { success: true, mayShare, place: at.place, name: at.name, ask, changedSince, askRefusal: unshown ? skillShareShowText(unshown) : null }
    } catch (error) {
      console.error('Skill ask state error:', error instanceof Error ? error.message : 'unknown')
      return { success: false, error: SKILL_ASK_UNREADABLE }
    }
  })

  ipc.handle('skillAsk:ask', async (_, rootPath: string, skillPath: string): Promise<SkillAskResult> => {
    try {
      const at = located(rootPath, skillPath)
      if ('error' in at) return { success: false, error: at.error }
      const read = await readAtPlace(at)
      if (!read) return { success: false, error: noLinkOnTheWay(at.root, at.rel) ? SKILL_ASK_UNREADABLE : SKILL_ASK_LINKED }
      if ('refused' in read) return { success: false, error: read.refused }
      const outputs = outputLikePaths(read.map(f => f.path))
      if (outputs.length > 0) return { success: false, error: skillAskOutputsText(outputs) }
      if (read.length > SHELF_LIMITS.files || read.reduce((n, f) => n + f.bytes.length, 0) > SHELF_LIMITS.skillBytes) return { success: false, error: SKILL_ASK_TOO_MUCH }
      const unshown = skillShareShowProblem(read)
      if (unshown) return { success: false, error: skillShareShowText(unshown) }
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
      // 1. The fixed files — refused by the server once placed or superseded by a newer approved request — bound to
      //    the hash the card showed (computed again here from the bytes and the place) before anything is sent or written.
      const got = await call(companyId, `/skill-asks/${approvalId}/files`, 'GET')
      if (!got) return { success: false, error: SKILL_PLACE_OFFLINE, approved }
      if (got.status !== 200) return { success: false, error: refusalText(got), approved, code: codeOf(got) }
      const checked = verifySkillShareFiles(got.json?.data, { approvalId, hash }, sha256Hex, text => new Uint8Array(Buffer.from(text, 'base64')))
      if (!checked.ok) return { success: false, error: SKILL_PLACE_MISMATCH, approved }
      const rel = checked.place === null ? `.claude/skills/${checked.name}` : `${checked.place}/.claude/skills/${checked.name}`
      if (shelfPlaceOfSkillFolder(rel)?.name !== checked.name) return { success: false, error: SKILL_PLACE_MISMATCH, approved }
      if (checked.place !== null && !fs.existsSync(path.join(root, checked.place))) return { success: false, error: SKILL_PLACE_NOT_DOWNLOADED, approved }
      if (!placeIsSafe(root, rel)) return { success: false, error: SKILL_PLACE_LINKED, approved }
      const target = deps.paths.validate(path.join(root, rel))
      // 2. The approval with that hash, through 「承認して置く」's own route (already approved: placing again).
      if (checked.state === 'pending') {
        const r = await call(companyId, `/skill-asks/${approvalId}/approve`, 'POST', { hash, reason })
        if (!r) return { success: false, error: SKILL_PLACE_OFFLINE, approved }
        if (r.status !== 200) return { success: false, error: refusalText(r), approved, code: codeOf(r) }
      }
      approved = true
      // 3. Exactly those files, written beside the place in .backups (never synced), read back, then moved in —
      //    the place checked again right before each change (the network waits above took time).
      if (!placeIsSafe(root, rel)) return { success: false, error: SKILL_PLACE_LINKED, approved }
      const backups = path.join(root, '.backups')
      if (!fs.existsSync(backups)) fs.mkdirSync(backups)
      if (!placeIsSafe(root, rel)) return { success: false, error: SKILL_PLACE_LINKED, approved }
      const staging = path.join(backups, `.skill-ask-${randomBytes(6).toString('hex')}`)
      let kept: string | null = null
      fs.mkdirSync(staging)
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
        // The server's word right before anything at the place changes: still approved, not placed, and no newer
        // request for the same place approved meanwhile (an older content never replaces a newer one).
        const may = await call(companyId, `/skill-asks/${approvalId}/may-place`, 'GET')
        if (!may) return { success: false, error: SKILL_PLACE_OFFLINE, approved }
        if (may.status !== 200) return { success: false, error: refusalText(may), approved, code: codeOf(may) }
        if (!placeIsSafe(root, rel)) return { success: false, error: SKILL_PLACE_LINKED, approved }
        if (fs.existsSync(target)) {
          const moved = moveToBackup(root, 'skill_ask_replaced', [rel], deps.now?.() ?? new Date())
          if (moved === 'backups') return { success: false, error: SKILL_PLACE_FAILED, approved }
          kept = moved
        }
        fs.mkdirSync(path.dirname(target), { recursive: true })
        if (!placeIsSafe(root, rel)) return { success: false, error: SKILL_PLACE_LINKED, approved }
        fs.renameSync(staging, target)
      } finally {
        fs.rmSync(staging, { recursive: true, force: true })
      }
      // 4. Placed: the server keeps it, so this request is never placed again (a lost answer: the card offers
      //    ［もう一度置く］ and the server refuses nothing newer than it; the same files are placed once more).
      const done = await call(companyId, `/skill-asks/${approvalId}/placed`, 'POST', { hash })
      if (done && done.status === 409 && codeOf(done) === 'SKILL_ASK_SUPERSEDED') {
        // A newer request was approved between the check and now: take this content away again (kept in .backups)
        // and put back what stood there, so nothing older is shared over the newer one.
        takeBack(root, rel, kept, deps.now?.() ?? new Date())
        return { success: false, error: refusalText(done), approved, code: codeOf(done) }
      }
      if (!done || done.status !== 200) console.warn('Skill place: the placement was not recorded on the server')
      if (fs.existsSync(path.join(root, '.git'))) deps.makeShared(root, `${rel}/`)
      return { success: true }
    } catch (error) {
      console.error('Skill place error:', error instanceof Error ? error.message : 'unknown')
      return { success: false, error: SKILL_PLACE_FAILED, approved }
    }
  })
}

/**
 * Undo a placement the server refused afterwards: the placed folder to `.backups/<stamp>_skill_ask_superseded`, and
 * the folder that stood there (`kept`, its `.backups` copy) renamed back — each only with no link on the way.
 */
function takeBack(root: string, rel: string, kept: string | null, at: Date): void {
  if (!placeIsSafe(root, rel)) return
  if (moveToBackup(root, 'skill_ask_superseded', [rel], at) === 'backups') return
  if (kept === null) return
  const copy = path.join(root, kept, ...rel.split('/'))
  if (kindAt(copy) === 'folder' && placeIsSafe(root, rel)) fs.renameSync(copy, path.join(root, ...rel.split('/')))
}

/** What is at `abs`, never following a link. */
function kindAt(abs: string): 'none' | 'link' | 'folder' | 'other' {
  try {
    const st = fs.lstatSync(abs)
    return st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : 'other'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'none'
    throw error
  }
}

/**
 * Safe to write right now: `.backups` a real folder (or not there yet), and every step from the company folder to
 * the Skill's folder — its department, `.claude`, `skills`, the Skill's folder itself — a real folder or not there
 * yet, never a link (a link would put the Skill in another department, or anywhere) nor a file. Asked before
 * staging and again right before each change.
 */
function placeIsSafe(root: string, rel: string): boolean {
  if (!['none', 'folder'].includes(kindAt(path.join(root, '.backups')))) return false
  return noLinkOnTheWay(root, rel)
}

/**
 * Every step from the company folder down `rel` a real folder or not there yet (placing makes it; reading finds
 * nothing), never a link nor a file.
 */
function noLinkOnTheWay(root: string, rel: string): boolean {
  let at = root
  for (const part of rel.split('/')) {
    at = path.join(at, part)
    const kind = kindAt(at)
    if (kind === 'none') return true
    if (kind !== 'folder') return false
  }
  return true
}
