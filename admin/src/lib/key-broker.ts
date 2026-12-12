/**
 * Words and draft helpers for the 「API キー」 page (the key broker's admin).
 * Validation is shared/core/key-broker.ts, the server's own copy.
 */
import {
  builtinBrokerService,
  builtinHostsOutside,
  normalizeBrokerHost,
  normalizeBrokerModel,
  normalizeBrokerPathPrefix,
  normalizeRelayCheckPath,
  normalizeRelayFormat,
  normalizeRelayHeaderName,
  parseBrokerDisplayName,
  parseRelayBaseUrl,
  relayBaseUrl,
  isValidRelayServiceId,
  serviceAllowsOwnKeys,
  decideCompanyKey,
  NOBODY,
  upgradeBrokerAudience,
  type BrokerAudience,
  type BrokerCaps,
  type BrokerKeyCheckResult,
  type BrokerKeyRule,
  type BrokerKeyStatus,
  type BrokerServiceCategory,
  type BrokerStatusReason,
} from '../../../shared/core/key-broker'
export {
  BROKER_KEY_SLOT,
  brokerServiceEnvNames,
  checkBrokerSecret,
  isValidBrokerServiceName,
  isValidRelayServiceId,
  normalizeRelayFormat,
  normalizeRelayHeaderName,
  parseRelayBaseUrl,
  relayBaseUrl,
} from '../../../shared/core/key-broker'
import type { BrokerChangeDetail, BrokerKeyRef, BrokerKeySnapshot, BrokerKeySummary, BrokerView } from '../../../shared/types/key-broker'

export const CATEGORY_LABELS: Record<BrokerServiceCategory, string> = {
  person: '本人として動く',
  tool: '道具として使う',
  system: '会社のシステム',
}

export const CATEGORY_HELP: Record<BrokerServiceCategory, string> = {
  person: 'メール・チャット・カレンダーなど、使う人本人として動くもの',
  tool: 'AI・地図・翻訳・検索など、会社の契約で誰でも使えるもの',
  system: '顧客管理・会計など、会社のシステム',
}

export const RULE_LABELS: Record<BrokerKeyRule, string> = {
  'company-only': '会社の鍵だけ',
  'user-only': '自分の鍵だけ',
  'company-first': '会社の鍵が優先、なければ自分の鍵',
}

/**
 * A built-in service's key saved with hosts that are not its service's (before
 * the server refused that): the relay never uses it. The sentence that says so
 * on its row, or null when the key is fine.
 */
export function misdirectedKeyText(k: { scope: string; service: string; destinations: { hosts: readonly string[] } }): string | null {
  const builtin = builtinBrokerService(k.service)
  if (!builtin || builtinHostsOutside(k.service, k.destinations.hosts).length === 0) return null
  const fix = k.scope === 'company'
    ? `「設定を変更」から保存し直すと、送り先が ${builtin.defaultHosts.join('、')} に直ります。`
    : 'この鍵を削除して、メンバーに登録し直してもらってください。'
  return `送り先が ${builtin.label} のものではないため、この鍵は使われていません。${fix}`
}

/**
 * 「このサービスは、この鍵を使う」: a service with two or more company keys, the
 * keys that can be chosen (active ones) and the one chosen. Services with one
 * company key or none need no choice and are left out.
 */
export interface KeyChoice {
  service: string
  label: string
  /** Active company keys of the service (a stopped key cannot be chosen). */
  keys: BrokerKeySummary[]
  chosenId: string | null
  /**
   * The members whose call, with no work clue, finds no one key until the admin chooses: the server's ① (each key's
   * `usableBy`) weighed by the core's ② (`decideCompanyKey`). `notChosen`: stopped (it narrowed to two or more 全社 keys);
   * `unsettled`: nothing narrowed them — under 会社優先 such a member's own key is used, else they stop too.
   * Both 0 = nobody: the choice is offered, nothing is said to stop.
   */
  stopped: { notChosen: number; unsettled: number }
  /** The service's rule (会社優先 lets an unsettled call fall back to the member's own key). */
  rule: BrokerKeyRule
}

/** The members a service's company keys leave without one key until the admin chooses (see `KeyChoice.stopped`). */
function stoppedWithoutChoice(keys: readonly BrokerKeySummary[], chosenKeyId: string | null): KeyChoice['stopped'] {
  // The server already decided ① per key (usableBy): each key reads here as "these people, by name", with its own
  // work dial (②), so the core's decision runs on exactly the server's answer.
  const candidates = keys.map((k) => ({
    id: k.id, active: k.status === 'active',
    audience: { ...NOBODY, allDepartments: k.audience.allDepartments, departmentIds: k.audience.departmentIds, addUserIds: k.usableBy.map((u) => u.userId) },
  }))
  const people = [...new Set(keys.flatMap((k) => k.usableBy.map((u) => u.userId)))]
  const out = { notChosen: 0, unsettled: 0 }
  for (const userId of people) {
    const decided = decideCompanyKey({ keys: candidates, person: { userId, departmentIds: null, groupIds: [] }, hintDepartmentId: null, includeStopped: false, connectionKeyId: null, chosenKeyId })
    if (decided === 'not-chosen') out.notChosen++
    if (decided === 'unsettled') out.unsettled++
  }
  return out
}

export function keyChoices(view: BrokerView): KeyChoice[] {
  return view.services.flatMap((s) => {
    const all = view.keys.filter((k) => k.scope === 'company' && k.service === s.service)
    if (all.length < 2) return []
    const keys = all.filter((k) => k.status === 'active')
    return [{ service: s.service, label: s.label, keys, chosenId: s.defaultKeyId, stopped: stoppedWithoutChoice(all, s.defaultKeyId), rule: s.rule }]
  })
}

/** Whether 「この鍵を使う」 warns: some member's call finds no one key until the admin chooses. */
export const keyChoiceNeeded = (c: KeyChoice) => c.stopped.notChosen + c.stopped.unsettled > 0

export const KEY_CHOICE_HELP =
  '同じサービスに会社の鍵が2つ以上あるときは、どの鍵を使うかをここで選びます。使える鍵が1つだけの人はその鍵を、仕事の部署で1つに決まるときはその鍵を使います。選んだ鍵を止めたり削除したりすると「選んでいない」に戻り、もう一度選ぶまで別の鍵が勝手に使われることはありません。'

/**
 * The warning under a service whose key is not chosen while some members' calls need it. The own-key fallback is said
 * only where the core makes it (会社優先 and a call nothing narrowed: `settleCompanyKey`); a call narrowed to two or more
 * 全社 keys stops even with an own key.
 */
export function keyChoiceNeededText(c: KeyChoice): string {
  const people = c.stopped.notChosen + c.stopped.unsettled
  const head = `${c.label} の会社の鍵を2つ以上使える人が${people}人います。どの鍵を使うか選んでください。選ぶまで、その人の AI は、仕事の部署で1つに決まらないとき ${c.label} の会社の鍵を使えません`
  if (c.rule !== 'company-first' || c.stopped.unsettled === 0) return `${head}。`
  const some = c.stopped.notChosen > 0 ? `（そのうち${c.stopped.unsettled}人は、` : '（'
  return `${head}${some}「会社の鍵が優先」なので、自分の鍵があれば、自分の鍵を使います）。`
}

/** One chosen key as a choice / history label: its name and last 4 (never its value). */
export const keyChoiceLabel = (k: { displayName: string; last4: string }) => `${k.displayName}（…${k.last4}）`

/** Per person on a company key: follow the key's people (全員, or its 所属 / groups), always (added), or never (removed). */
export type PersonChoice = 'follow' | 'add' | 'remove'

/**
 * The choices the form offers a person, as the key reads them (shared/core `companyKeyPeople`). Under 全員 an addition
 * means nothing; under 指定した人 a removal counts only while people come by 所属 or group — then all three are offered,
 * so someone taken off is shown as taken off and can be put back off (never shown as "follow", which the lists let in).
 */
export function personChoiceOptions(everyone: boolean, byLists: boolean): Array<{ value: PersonChoice; label: string }> {
  if (everyone) return [{ value: 'follow', label: '使える' }, { value: 'remove', label: '使えない（除外）' }]
  if (byLists) return [{ value: 'follow', label: '所属・グループのとおり' }, { value: 'add', label: '使える' }, { value: 'remove', label: '使えない（除外）' }]
  return [{ value: 'follow', label: '使えない' }, { value: 'add', label: '使える' }]
}

/** What the form shows for a person's stored choice: itself when offered, else what it amounts to (follow). */
export function personChoiceShown(choice: PersonChoice, everyone: boolean, byLists: boolean): PersonChoice {
  return personChoiceOptions(everyone, byLists).some((o) => o.value === choice) ? choice : 'follow'
}

export const STATUS_LABELS: Record<BrokerKeyStatus, string> = {
  active: '使用中',
  disabled: '停止中',
}

export const CAP_LABELS: Record<keyof BrokerCaps, string> = {
  requestsPerDay: '1日の回数（全体）',
  tokensPerDay: '1日のトークン数（全体）',
  requestsPerMemberPerDay: '1日の回数（1人あたり）',
  tokensPerMemberPerDay: '1日のトークン数（1人あたり）',
}
export const CAP_KEYS = Object.keys(CAP_LABELS) as Array<keyof BrokerCaps>

/**
 * How the one check of a saved key went (a read-only request to the service).
 * The words claim no more than that: valid now, refused, or not known.
 */
export const CHECK_RESULT_TEXT: Record<BrokerKeyCheckResult, string> = {
  valid: '鍵が有効なことを確かめました',
  rejected: 'この鍵は使えませんでした（発行元の画面で確かめてください）',
  unreachable: '確かめられませんでした（通信できません）。鍵は保存しました',
  unconfirmed: '確かめられませんでした（発行元から、はっきりした答えがありませんでした）。鍵は保存しました',
  limited: '鍵は使えますが、権限が足りないかもしれません（発行元の画面で、鍵の権限を確かめてください）。鍵は保存しました',
  'not-checkable': 'この鍵は、実際に使うまで確かめられません。鍵は保存しました',
}

/** The one switch per service: what it does, for the admin (shown under it). */
export const OWN_KEYS_SWITCH_HELP =
  'オンにすると、メンバーが「設定 → Claude・Gemini などの鍵」から自分の鍵を登録できます。送り先はこのサービスの決まった宛先だけです。会社の鍵が使える仕事では会社の鍵を、ないときは自分の鍵を使います（会社優先）。オフにすると会社の鍵だけを使い、登録済みの自分の鍵は使われなくなります（消えません）。'

/** Why API keys cannot be registered (the server has no usable key-encryption key). */
export const BROKER_OFF_TEXT: Record<BrokerStatusReason, string> = {
  'not-configured': 'サーバーに、API キーを暗号化するための「鍵の鍵」がまだ設定されていません。',
  'kek-unreadable': 'サーバーの「鍵の鍵」のファイルを開けませんでした。',
  'kek-invalid': 'サーバーの「鍵の鍵」のファイルの中身が正しくありません。',
  'kek-insecure': 'サーバーの「鍵の鍵」のファイルが安全な置き方になっていないため、使っていません（他の人が読める、またはデータのフォルダの中にある）。',
}
export const BROKER_OFF_HELP = 'このあいだは API キーを登録・差し替えできません。サーバーの管理者に、セルフホストの手順書の「Key broker」の設定を依頼してください。'

/** Text area lines → entries (blank lines and `#` comments dropped). */
export function linesOf(text: string): string[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
}

const unique = (values: (string | undefined)[]) => [...new Set(values.filter((v): v is string => !!v))]

export const invalidHosts = (text: string) => linesOf(text).filter((l) => !normalizeBrokerHost(l))
export const invalidPathPrefixes = (text: string) => linesOf(text).filter((l) => !normalizeBrokerPathPrefix(l))
export const invalidModels = (text: string) => linesOf(text).filter((l) => !normalizeBrokerModel(l))
export const hostsOf = (text: string) => unique(linesOf(text).map(normalizeBrokerHost))
export const pathPrefixesOf = (text: string) => unique(linesOf(text).map(normalizeBrokerPathPrefix))
export const modelsOf = (text: string) => unique(linesOf(text).map(normalizeBrokerModel))

/** A cap field: '' = none, else a whole number ≥ 1 (undefined = invalid). */
export function capOf(text: string): number | null | undefined {
  const v = text.trim()
  if (!v) return null
  if (!/^\d+$/.test(v)) return undefined
  const n = Number(v)
  return n >= 1 && n <= 1_000_000_000 ? n : undefined
}

export interface Names {
  member: (userId: string) => string
  department: (departmentId: string) => string
  /** A group's name (グループ管理); absent where the groups were not read. */
  group?: (groupId: string) => string
}

/** Dial ①: 「全社」 or 「営業部・開発部」. */
export function describeWork(a: BrokerAudience, names: Names): string {
  return a.allDepartments ? '全社' : a.departmentIds.map(names.department).join('・') || '（部署の指定なし）'
}

/** Dial ②: 「全員 − 鈴木」, 「田中、佐藤」. */
export function describePeople(a: BrokerAudience, names: Names): string {
  if (a.everyone) return a.removeUserIds.length ? `全員 − ${a.removeUserIds.map(names.member).join('、')}` : '全員'
  // People by name, by 所属 and by group (key-broker.md "Who may use a company key"); a removal holds over all of them.
  const departments = a.memberDepartmentIds ?? []
  const groups = a.groupIds ?? []
  const parts = [
    ...a.addUserIds.map(names.member),
    ...(departments.length ? [`所属：${departments.map(names.department).join('・')}`] : []),
    ...(groups.length ? [`グループ：${groups.map(names.group ?? (() => '（グループ）')).join('・')}`] : []),
  ]
  if (!parts.length) return 'だれもいない'
  const removed = departments.length || groups.length ? a.removeUserIds.filter((u) => !a.addUserIds.includes(u)) : []
  return parts.join('、') + (removed.length ? `（${removed.map(names.member).join('、')}を除く）` : '')
}

/** Why a member can use a key now, after their name (only the ways that are not the key's own list). */
export const KEY_USER_VIA: Partial<Record<string, string>> = { department: '所属で', group: 'グループで' }

/** Both dials in one line (the history; entries from before the dials are converted by the caller). */
export function describeAudience(a: BrokerAudience, names: Names): string {
  return `${describeWork(a, names)}の仕事で、${describePeople(a, names)}`
}

export function describeCaps(c: BrokerCaps): string {
  const parts = CAP_KEYS.filter((k) => c[k] !== null).map((k) => `${CAP_LABELS[k]} ${c[k]!.toLocaleString('ja-JP')}`)
  return parts.length ? parts.join('、') : '上限なし'
}

/** 「12 回・3,400 トークン（1日の回数の上限 100）」; 「上限に達しました」 when a total cap is reached. */
export function describeUsage(u: { requests: number; tokens: number }, c: BrokerCaps): string {
  const base = `${u.requests.toLocaleString('ja-JP')} 回・${u.tokens.toLocaleString('ja-JP')} トークン`
  const reached = (c.requestsPerDay !== null && u.requests >= c.requestsPerDay) || (c.tokensPerDay !== null && u.tokens >= c.tokensPerDay)
  return reached ? `${base}（今日の上限に達しました）` : base
}

const keyName = (k: { displayName: string; service: string }) => `「${k.displayName}」（${k.service}）`

const CHECK_NOTE: Record<BrokerKeyCheckResult, string> = {
  valid: '有効を確認',
  rejected: '使えない鍵',
  unreachable: '確認できず・通信できません',
  unconfirmed: '確認できず',
  limited: '権限が足りないかも',
  'not-checkable': '確認の方法なし',
}
const checkNote = (check: BrokerKeyCheckResult | undefined) => (check ? `・${CHECK_NOTE[check]}` : '')

/** The service's own-key switch is on (rule and destinations both allow own keys). */
export const ownKeysOn = (s: { rule: BrokerKeyRule; ownKeyHosts: string[] }) => serviceAllowsOwnKeys(s)

function fieldLines(name: string, before: Partial<BrokerKeySnapshot>, after: Partial<BrokerKeySnapshot>, names: Names): string[] {
  const lines: string[] = []
  if ('displayName' in after) lines.push(`${name}: 名前 ${before.displayName} → ${after.displayName}`)
  if ('status' in after && after.status && before.status) lines.push(`${name}: ${STATUS_LABELS[before.status]} → ${STATUS_LABELS[after.status]}`)
  if ('destinations' in after && after.destinations) lines.push(`${name}: 送り先 → ${after.destinations.hosts.join('、')}`)
  if ('audience' in after && after.audience) lines.push(`${name}: 使える人 → ${describeAudience(upgradeBrokerAudience(after.audience), names)}`)
  if ('caps' in after && after.caps) lines.push(`${name}: 上限 → ${describeCaps(after.caps)}`)
  if ('allowPrivateContent' in after) lines.push(`${name}: 非公開の内容を送ってよい ${before.allowPrivateContent ? 'はい' : 'いいえ'} → ${after.allowPrivateContent ? 'はい' : 'いいえ'}`)
  return lines
}

function defaultKeyLine(c: { service: string; before: BrokerKeyRef | null; after: BrokerKeyRef | null; because?: 'stopped' | 'deleted' }): string {
  if (c.because) return `${c.service}: 使う鍵 ${c.before ? keyChoiceLabel(c.before) : ''} を${c.because === 'stopped' ? '止めた' : '削除した'}ため、選んでいない状態に戻りました`
  return `${c.service}: 使う鍵 → ${c.after ? keyChoiceLabel(c.after) : '選んでいない'}`
}

/** The history's lines for one change (never a key's value: only its last 4). */
export function brokerChangeLines(c: BrokerChangeDetail, names: Names): string[] {
  switch (c.action) {
    case 'create':
      return [`${keyName(c.key)} を登録（…${c.key.last4}）${checkNote(c.check)}`]
    case 'replace':
      return [`${keyName(c)} のキーを差し替え（…${c.last4Before} → …${c.last4After}）${checkNote(c.check)}`]
    case 'update':
      return fieldLines(keyName(c), c.before, c.after, names)
    case 'delete':
      return [`${keyName(c.key)} を削除（…${c.key.last4}）`]
    case 'service': {
      const b = c.before
      const lines: string[] = []
      if (!b || b.rule !== c.after.rule) lines.push(`${c.service}: 決め方 → ${RULE_LABELS[c.after.rule]}`)
      if (!b || b.category !== c.after.category) lines.push(`${c.service}: 種類 → ${CATEGORY_LABELS[c.after.category]}`)
      if (!b || b.ownKeyHosts.join() !== c.after.ownKeyHosts.join()) {
        lines.push(`${c.service}: 自分の鍵の送り先 → ${c.after.ownKeyHosts.join('、') || 'なし'}`)
      }
      return lines
    }
    case 'relay-service': {
      if (!c.after) return [`${c.service}: 登録したサービスを削除（${c.before ? relayBaseUrl(c.before) : ''}）`]
      if (!c.before) return [`${c.service}: サービス「${c.after.label}」を登録（送り先 ${relayBaseUrl(c.after)}、鍵を入れるヘッダ ${c.after.header}）`]
      const lines: string[] = []
      if (c.before.label !== c.after.label) lines.push(`${c.service}: 名前 ${c.before.label} → ${c.after.label}`)
      if (relayBaseUrl(c.before) !== relayBaseUrl(c.after)) lines.push(`${c.service}: 送り先 → ${relayBaseUrl(c.after)}`)
      if (c.before.header !== c.after.header || c.before.format !== c.after.format) lines.push(`${c.service}: 鍵の渡し方 → ${c.after.header}: ${c.after.format}`)
      if ((c.before.checkPath ?? '') !== (c.after.checkPath ?? '')) lines.push(`${c.service}: 鍵を確かめる住所 → ${c.after.checkPath || 'なし'}`)
      return lines
    }
    case 'read-only':
      return [`${c.service}: 中継 → ${c.after ? '閲覧のみ' : '読み書き'}`]
    case 'default-key':
      return [defaultKeyLine(c)]
    case 'settings': {
      const lines: string[] = []
      if (c.before.memberKeysAllowed !== c.after.memberKeysAllowed) {
        lines.push(`メンバーが自分の鍵を登録: ${c.before.memberKeysAllowed ? '許可' : '不可'} → ${c.after.memberKeysAllowed ? '許可' : '不可'}`)
      }
      if (c.after.internalHosts) lines.push(`社内の宛先の例外 → ${c.after.internalHosts.join('、') || 'なし'}`)
      return lines
    }
  }
}

/** A generic service being typed in the admin's form (K9). */
export interface RelayDraft {
  service: string
  label: string
  baseUrl: string
  header: string
  format: string
  /** Optional: the read-only path that checks a key when it is saved ('' = none). */
  checkPath?: string
}

/**
 * What is written wrongly in a generic-service draft, in plain Japanese (the
 * server applies the same rules: shared/core). Empty = it can be saved.
 */
export function relayDraftErrors(d: RelayDraft, opts: { existing: boolean }): string[] {
  const errors: string[] = []
  if (!opts.existing && d.service && !isValidRelayServiceId(d.service)) {
    errors.push('サービス名は半角の英小文字と数字で、言葉の区切りは「-」です（例: crm、case-master）。gemini・openai・anthropic は使えません。')
  }
  if (d.label && 'error' in parseBrokerDisplayName(d.label)) errors.push('表示名は80文字までで書いてください。')
  if (d.baseUrl && 'error' in parseRelayBaseUrl(d.baseUrl)) {
    errors.push('送り先は https:// で始まる住所で書きます（例: https://api.example.com/v2）。http・ポート番号・IP アドレス・localhost・社内向けの名前（.local / .internal）・? 以降は書けません。')
  }
  if (d.header && !normalizeRelayHeaderName(d.header)) {
    errors.push('鍵を入れるヘッダの名前に使えない書き方です（Host・Cookie・Content-…・X-Forwarded-… などは使えません）。')
  }
  if (d.format && !normalizeRelayFormat(d.format)) errors.push('値の形には {key} をちょうど1つ入れます（例: Bearer {key}）。半角の文字だけが使えます。')
  if (d.checkPath?.trim() && !normalizeRelayCheckPath(d.checkPath.trim())) {
    errors.push('鍵を確かめる住所は「/」で始まるパスだけを書きます（例: /me）。? 以降・%・..・空白は書けません。')
  }
  return errors
}

/** The draft is complete (every field filled). */
export const relayDraftComplete = (d: RelayDraft) => !!(d.service && d.label.trim() && d.baseUrl.trim() && d.header.trim() && d.format.trim())
