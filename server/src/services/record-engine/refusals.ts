/** The engine's refusals that more than one operation (or another service) gives. */
import { SERVICE_STATE_TYPES } from '../../../shared/core/core-types'
import { NO_COMPANY_FOLDER_FILE_LINK } from '../../../shared/core/company-folder'
import { FEATURE_OFF } from '../../../shared/core/features'
import { TYPE_RETIREMENT_WORDS } from '../../../shared/core/type-retirement'
import { refuse, type Refusal } from '../outcome'
import { outsideChanges, type OutsideOwned } from '../../../shared/core/outside-fields'
import type { Member } from '../access'
import type { ActorInput, RecordEngineDeps } from './types'

export const conflict = (error: string, code: string, extra: Record<string, unknown> = {}) => refuse('conflict', error, { code, ...extra })

/** Says nothing about where the record is (a private folder's name never leaks). */
/**
 * A change after which whoever makes it no longer reads the record (its type is read by the people its fields hold, and
 * they take themselves out): asked once before it is written (`WOULD_LOSE_SIGHT`, 409). The app shows `error` in its
 * ConfirmDialog and sends the action again with `loseSight: true`; an AI is not let through (the person decides it).
 */
export const WOULD_LOSE_SIGHT = {
  code: 'WOULD_LOSE_SIGHT',
  error: (labels: string) => `「${labels}」を変えると、あなたはこの記録を見られなくなります。`,
  ai: (labels: string) => `「${labels}」を変えると、頼んだ人がこの記録を見られなくなるため、AI では変えません。本人に画面で変えてもらってください。`,
} as const
export const ASSIGNEE_CANNOT_READ = 'この人はこの記録を見られないため、担当にできません。見られる人を選んでください。'
/** The same for the person who checks the work (確かめる人, task `reviewer`): their turn would be a record they cannot open. */
/** A まとまり's 責任者 (the `bundle` interface's `owner`) must be able to open it (review of #894). */
export const OWNER_CANNOT_READ = 'この人はこの記録を見られないため、責任者にできません。見られる人を選んでください。'
export const REVIEWER_CANNOT_READ = 'この人はこの記録を見られないため、確かめる人にできません。見られる人を選んでください。'
/** Making a record of a type only some members see (records.md "Audiences"), by someone else: they could not see it themselves. */
export const outsideTypeAudience = (label: string) =>
  refuse('forbidden', `「${label}」を見られる人に入っていないため、作れません。管理者に相談してください`, { code: 'OUTSIDE_AUDIENCE' })

export const bad = (error: string, code = 'BAD_REQUEST') => refuse('bad-request', error, { code })

/**
 * An OK statement naming someone who may not be named (another company's
 * id, someone who cannot read the record): one answer, no place named.
 */
export const OK_BY_CANNOT_READ = {
  error: 'この人はこの記録を見られないため、OK した人にできません。記録を見られる人を選ぶか、OK のいきさつを書いてください。',
  code: 'OK_BY_CANNOT_READ',
}

/** The generic undo of an entry with an outside system's receipt (undo.ts): it would change ACB's side alone. */
export const OUTSIDE_CHANGE_NOT_UNDOABLE = 'この変更は外のサービスの内容と合わせてあるため、ここでは取り消せません。外のサービスの今の内容を見て、必要なら直してください。'

/** The generic create refuses the types the server's own services make (records.md "Service-owned types"). */
export const TYPE_CREATED_BY_SERVICE = { error: 'この種類の記録は ACB が決まった手順で作ります。ここからは作れません', code: 'TYPE_CREATED_BY_SERVICE' }
/** …and the generic action / undo routes refuse the types whose state only those services change. */
export const STATE_CHANGED_BY_SERVICE = { error: 'この記録の状態は、決まった画面の手順でだけ変わります', code: 'STATE_CHANGED_BY_SERVICE' }
export const serviceStateOnly = (type: string) => SERVICE_STATE_TYPES.includes(type)

/**
 * Linking a file to a record that may not reach it (a file the member cannot
 * read, or one inside a private folder for a record outside it): one answer
 * for both, naming no place (a private folder's name never leaks).
 */
export const FILE_NOT_LINKABLE = {
  error: 'このファイルはこの記録につなげません。あなたが見られないファイルか、この記録を見る人には見せられない場所のファイルです。',
  code: 'FILE_NOT_LINKABLE',
}

/**
 * A decision's file material the record may not name (records.md "Evidence"): a file the member
 * cannot read, or one inside a private folder for a record outside it — one answer, naming no place.
 */
export const MATERIAL_NOT_USABLE = {
  error: 'このファイルは判断の材料にできません。あなたが見られないファイルか、この記録を見る人には見せられない場所のファイルです。',
  code: 'BAD_MATERIAL',
} as const

/**
 * A record link on create whose target the member cannot see: a missing record,
 * another member's owner-only record and an unreadable private one all get this
 * one answer (records.md "Owner-only records").
 */
export const LINK_TARGET_NOT_FOUND = { error: 'つなぐ先の記録が見つかりません', code: 'LINK_TARGET_NOT_FOUND' }

/**
 * A folder a server-only record cannot be placed in — inside a private folder (readable or not),
 * one the member cannot read, or one that is not in the company folder: one answer, so it never
 * tells whether a private folder of that name exists (audit B-M1, private-folders.md decision B).
 */
export const FOLDER_NOT_PLACEABLE = {
  error: 'このフォルダには記録を置けません。部署のフォルダを選んでください（非公開のフォルダや、会社のフォルダにまだ無いフォルダには置けません）',
  code: 'FOLDER_NOT_PLACEABLE',
} as const

/**
 * 全社 is a choice (records.md "全社 is a choice"): a create that says nowhere — no folder, not
 * owner-only, no list, not `place: 'company'`, nothing inherited — once that is no longer read as the
 * whole company. A person's; the AI has its own (`AI_PLACE_REQUIRED`). Names no place and no title.
 */
export const PLACE_REQUIRED = {
  error: '見せる範囲が決まっていません。部署を選ぶか、会社全体にするかを選んでください。',
  code: 'PLACE_REQUIRED',
} as const
/**
 * The member's AI never makes a record that names another member in a person field (担当・確かめる人・頼んだ人・責任者…):
 * it would reach that person at once with nobody having pressed anything (とまり design D7, piece U4; records.md "Where
 * the AI puts a request"). The member asks through the 「頼む案」 card, or the task list's ［頼む］. Names no one.
 */
export const AI_ASKS_BY_CARD = {
  error: 'AI はほかの人を担当などにした記録を作れません。ほかの人に頼むときは「頼む案」のカード（records_propose_ask）を出してメンバーに押してもらうか、メンバーにやることの一覧の［頼む］から頼んでもらってください。',
  code: 'AI_ASKS_BY_CARD',
} as const
/**
 * The member's AI never hands an existing record to another member either (owner decision 2026-12-01, U4 follow-up): an
 * action whose person argument (担当を替える, 見てもらう, 確かめる人・責任者を決める …) holds someone else would reach them
 * with nobody having pressed anything. When the member asked for it, the AI draws the 「渡す案」 card
 * (records_propose_hand) and the member's own press does it with their session; an older app without that card is told
 * the record screen's buttons, like `AI_ASKS_BY_CARD` names the task list's ［頼む］ (structure check 3, item 5). Names no one.
 */
export const AI_HANDS_BY_CARD = {
  error: 'AI はほかの人に記録を渡せません（担当を替える・見てもらう・確かめる人や責任者を決める）。メンバーに頼まれたときは「渡す案」のカード（records_propose_hand）を出してメンバーに押してもらうか、メンバーに記録の画面のボタン（担当を替える・見てもらう など）から渡してもらってください。',
  code: 'AI_HANDS_BY_CARD',
} as const
/**
 * The member's AI never makes what the whole company sees, whatever was said (`aiMayPlace`, shared/core/bundle-place.ts;
 * owner decision 2026-12-11, records.md "The AI never makes it company-wide"). Words the AI can pass on as they are;
 * the code is the one released apps' tools already explain (「どこに置くかメンバーに聞く」). One for a kind the member may
 * keep for themself, one for a business plugin's (never owner-only). Names no place and no title.
 */
export const AI_PLACE_REQUIRED = {
  error: '会社のみんなに見える記録は、AI からは作れません。どの部署に置くかを教えてください。あなただけに見える記録としてなら、部署を決めずに作れます（会社のみんなに見せたいときは、作ったあとでカード右上の「あなただけ」から、ご本人が出せます）。',
  code: 'PLACE_REQUIRED',
} as const
export const AI_PLUGIN_PLACE_REQUIRED = {
  error: '会社のみんなに見える記録は、AI からは作れません。どの部署に置くかを教えてください。案件などにつなぐ記録なら、どれにつなぐかを教えてください（この種類の記録は、あなただけに見えるようには作れません）。',
  code: 'PLACE_REQUIRED',
} as const

/**
 * What the member's AI makes from a message that came in is the member's own (`create.ts`; records.md "What the AI makes
 * from a message"): a department, a list, the whole company or a type that cannot be owner-only is refused, nothing
 * written. Names no place, message or title.
 */
export const AI_FROM_MESSAGE_OWN_ONLY = {
  error: '届いた連絡から AI が作る記録は、あなただけに見えるものにしかできません。部署やほかの人に見せたいときは、作ったあとでカード右上の「あなただけ」から、ご本人が出してください。',
  code: 'FROM_MESSAGE_OWN_ONLY',
} as const

/**
 * A company without the shared folder (services/company-folder.ts): a file path names a place on
 * one member's PC, which nobody else can open or check — new file links, attached versions and
 * file materials are refused. Null when the company has its folder (or the engine was not told).
 */
export function fileLinksUnavailable(hasCompanyFolder: ((companyId: string) => boolean) | undefined, companyId: string) {
  return hasCompanyFolder && !hasCompanyFolder(companyId)
    ? conflict(NO_COMPANY_FOLDER_FILE_LINK.error, NO_COMPANY_FOLDER_FILE_LINK.code)
    : null
}

/**
 * A record that is 「見るだけ」 now: of a feature the company turned off (「使う機能」, records.md "Features on
 * and off") or of a type a migration keeps so (records.md "Retired types"). It stays readable but nothing
 * changes it: 409 with the migration's own words and code (`TYPE_RETIRED`, `TYPE_MIGRATING`,
 * `TYPE_MIGRATION_WITHDRAWN`), else `FEATURE_OFF`. Null when neither.
 */
/**
 * A change only the connected service may make (shared/core/outside-fields.ts `outsideChanges`): nothing is written.
 * A field the person can write there is pointed to the screen's ［<service>に保存］ (the AI to the plugin's operation);
 * one only the service changes is pointed there. `fields` names them for the app; the words never name an id.
 */
export function outsideOwnedRefusal(
  owned: OutsideOwned | null, changes: ReadonlyArray<{ field: string; before: unknown; after: unknown }>,
  def: { fields: Readonly<Record<string, { label: string }>>; links: Readonly<Record<string, { label: string }>> } | undefined,
  actorKind: string,
): Refusal | null {
  const hit = outsideChanges(owned, changes)
  if (!hit || !owned) return null
  const label = (name: string) => name === 'title' ? '件名'
    : name.startsWith('links.') ? def?.links[name.slice('links.'.length)]?.label ?? 'つながり'
    : def?.fields[name]?.label ?? name
  const said = (names: string[]) => names.map(n => `「${label(n)}」`).join('、')
  const fields = [...hit.readOnly, ...hit.writable]
  if (owned.unreadable) return conflict(OUTSIDE_FIELD.unreadable(said(fields)), OUTSIDE_FIELD.unreadableCode, { fields })
  if (hit.readOnly.length > 0) {
    return conflict(OUTSIDE_FIELD.readOnly(said(hit.readOnly), owned.service), OUTSIDE_FIELD.readOnlyCode, { fields })
  }
  const words = actorKind === 'ai' ? OUTSIDE_FIELD.writableAi : OUTSIDE_FIELD.writable
  return conflict(words(said(hit.writable), owned.service), OUTSIDE_FIELD.writableCode, { fields, plugin: owned.pluginId, operation: owned.update })
}

/** The words of `outsideOwnedRefusal` (members read them; the AI reads its own). */
export const OUTSIDE_FIELD = {
  readOnlyCode: 'OUTSIDE_FIELD_READ_ONLY',
  writableCode: 'OUTSIDE_FIELD_WRITE_THERE',
  unreadableCode: 'OUTSIDE_FIELD_SETTING_UNREADABLE',
  unreadable: (labels: string) => `${labels}は、つなぎ方の設定が読めないため、いまは直せません。管理者に相談してください`,
  readOnly: (labels: string, service: string) => `${labels}は${service}の欄です。${service}で直してください（ACB からは直せません）`,
  writable: (labels: string, service: string) => `${labels}は${service}の欄です。欄の［${service}に保存］から直してください（ACB だけは変えていません）`,
  writableAi: (labels: string, service: string) => `${labels}は${service}の欄です。ACB だけは変えられません。つなぎ先の操作で${service}に書き込んでください`,
} as const

export function featureOffRefusal(deps: Pick<RecordEngineDeps, 'featureOff' | 'typeRetirement'>, companyId: string, type: string) {
  const reason = deps.typeRetirement?.(companyId, type) ?? null
  if (reason) return conflict(TYPE_RETIREMENT_WORDS[reason].refusal.error, TYPE_RETIREMENT_WORDS[reason].refusal.code)
  return deps.featureOff?.(companyId, type) ? conflict(FEATURE_OFF.error, FEATURE_OFF.code) : null
}

/**
 * Thrown by the closed-type gate (services/closed-type-gate.ts) inside a write's transaction: the type closed after
 * the writer's own check, or the writer has none. Rolled back; app.ts answers the refusal it carries.
 */
export class ClosedAtWrite extends Error {
  constructor(readonly refusal: Refusal) { super('closed at write') }
}

/**
 * The execution run's fence at the write (records.md "Execution runs"): only for the AI acting with a token bound to
 * a run. Called inside the write's transaction, after every await of the operation.
 */
export function runFenceRefusal(deps: Pick<RecordEngineDeps, 'runFence'>, member: Member, actor: ActorInput): Refusal | null {
  if (actor.kind !== 'ai' || !actor.runId || typeof actor.runGeneration !== 'number' || !deps.runFence) return null
  return deps.runFence(member, { id: actor.runId, generation: actor.runGeneration })
}
