// 「管理する人に頼む」 in a company with the shared folder (approvals.md "Skills asked to be shared"): the
// words of the Skill screen and the approval card, the IPC answers, and the check of the files an approver's app
// places — pure, shared by main and the renderer.

import { SHELF_LIMITS, shelfFilePathProblem, shelfPathClash } from '../../shared/core/skill-shelf'
import { approvalPayloadCanonical, skillSharePayload } from '../../shared/core/approvals'
import type { MySkillAsk } from '../../shared/types/approvals'
import { shelfVersionOf } from './skill-shelf'

/** skillAsk:state — what the Skill screen shows of a private Skill (null `ask`: never asked). */
export type SkillAskState =
  | {
    success: true; mayShare: boolean; place: string | null; name: string; ask: MySkillAsk | null; changedSince: boolean
    /** Why it cannot be asked about as it is (a file the approver could not read in full), null when it can. */
    askRefusal?: string | null
  }
  | { success: false; error: string }

/** skillAsk:ask */
export type SkillAskResult = { success: true } | { success: false; error: string }

/** skillAsk:place — 「承認して置く」 (`approved`: the approval went through even when placing did not). */
export type SkillPlaceResult = { success: true } | { success: false; error: string; approved: boolean; code?: string | null }

export const SKILL_ASK_NOT_A_PLACE = '全社か部署のいちばん上の Skill だけ頼めます。'
export const SKILL_ASK_UNREADABLE = 'Skill のフォルダを読めませんでした。'
export const SKILL_ASK_TOO_MUCH = `Skill が大きすぎます（${SHELF_LIMITS.files} 個・${SHELF_LIMITS.skillBytes / 1024 / 1024} MB まで）。`
export const SKILL_ASK_LINKED = 'Skill のフォルダか、そこまでの途中にリンク（シンボリックリンク）があるため、頼めません。'
export const SKILL_ASK_OFFLINE = 'サーバーにつながらないため、頼めませんでした。つながってから、もう一度やり直してください。'
export const SKILL_PLACE_OFFLINE = 'サーバーにつながらないため、置けませんでした。つながってから、もう一度やり直してください。'
export const SKILL_PLACE_NO_FOLDER = 'この会社のフォルダを開いてから、もう一度押してください。'
export const SKILL_PLACE_NOT_DOWNLOADED = 'この部署のフォルダがこの PC にないため、置けませんでした（ダウンロードしていません）。'
export const SKILL_PLACE_MISMATCH = '届いた中身が、承認しようとした中身と違うため、置きませんでした。もう一度開いて確かめてください。'
export const SKILL_PLACE_FAILED = 'Skill をフォルダに置けませんでした。'
export const SKILL_PLACED = '置きました。次の同期で、みんなに届きます。'
export const SKILL_PLACE_LINKED = 'Skill を置く場所の途中にリンク（シンボリックリンク）があるため、置きませんでした。'

/** 成果物 found in the Skill: the ask stops, naming them (they stay where they are). */
export function skillAskOutputsText(paths: readonly string[]): string {
  return `成果物のようなファイルが入っています（${paths.slice(0, 5).join('、')}${paths.length > 5 ? ' ほか' : ''}）。Skill の外に移してから、もう一度頼んでください。`
}

/** The state line of the member's own request on the Skill screen. */
export function skillAskStateText(ask: MySkillAsk, changedSince: boolean): string {
  if (ask.state === 'pending') {
    return changedSince
      ? '管理する人に頼んだあとで、この Skill を直しています。頼み直すと、前のお願いは古くなります。'
      : '管理する人に頼んでいます（確かめてもらうのを待っています）。'
  }
  if (ask.state === 'sent_back') return `断られました：${ask.reason ?? '（理由なし）'}。直してから、もう一度頼めます。`
  if (ask.state === 'approved') return '承認されました。管理する人が置くと、次の同期でみんなで使えるようになります。'
  if (ask.state === 'stale') return '前のお願いは古くなりました（頼み直しています）。'
  return 'お願いは終わっています。'
}

/**
 * The files the server hands an approver (`GET …/skill-asks/:id/files`), checked before anything is sent or written:
 * **the approval hash is computed again here** from the downloaded bytes and the destination (`skillSharePayload` +
 * `approvalPayloadCanonical`, the server's own construction) and must be the hash the card showed — so neither other
 * bytes nor another place can pass with hashes the same answer supplies. Every path is one a Skill may hold and the
 * listing is the fixed version. Any mismatch → nothing.
 */
export function verifySkillShareFiles(
  data: unknown,
  shown: { approvalId: string; hash: string },
  sha256: (data: Uint8Array | string) => string,
  fromBase64: (text: string) => Uint8Array,
): { ok: true; state: 'pending' | 'approved'; place: string | null; name: string; version: string; files: Array<{ path: string; bytes: Uint8Array }> } | { ok: false } {
  if (!data || typeof data !== 'object') return { ok: false }
  const d = data as Record<string, unknown>
  if (d.approvalId !== shown.approvalId || typeof d.version !== 'string' || typeof d.name !== 'string') return { ok: false }
  if (d.state !== 'pending' && d.state !== 'approved') return { ok: false }
  if (d.place !== null && typeof d.place !== 'string') return { ok: false }
  if (!Array.isArray(d.files) || d.files.length === 0 || d.files.length > SHELF_LIMITS.files) return { ok: false }
  const files: Array<{ path: string; bytes: Uint8Array; sha256: string; base64: string }> = []
  let total = 0
  for (const f of d.files as unknown[]) {
    const { path, base64 } = (f ?? {}) as Record<string, unknown>
    if (shelfFilePathProblem(path) !== null || typeof base64 !== 'string') return { ok: false }
    if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return { ok: false }
    const bytes = fromBase64(base64)
    total += bytes.length
    if (bytes.length > SHELF_LIMITS.fileBytes || total > SHELF_LIMITS.skillBytes) return { ok: false }
    // Our own digest of the bytes, never the one the answer claims.
    files.push({ path: path as string, bytes, sha256: sha256(bytes), base64 })
  }
  if (shelfPathClash(files.map(f => f.path)) !== null || !files.some(f => f.path === 'SKILL.md')) return { ok: false }
  if (shelfVersionOf(files, sha256) !== d.version) return { ok: false }
  const payload = skillSharePayload({
    place: d.place as string | null, name: d.name, version: d.version,
    files: files.map(f => ({ path: f.path, sha256: f.sha256, size: f.bytes.length, base64: f.base64 })),
  })
  if (`sha256:${sha256(approvalPayloadCanonical(payload))}` !== shown.hash) return { ok: false }
  return { ok: true, state: d.state, place: d.place as string | null, name: d.name, version: d.version, files: files.map(f => ({ path: f.path, bytes: f.bytes })) }
}
