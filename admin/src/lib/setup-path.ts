// 「動くまでの準備」 of a business and 「使えるまでの準備」 of a connector (管理画面の整理 段4, owner decision D4 2026-12-04; the
// approved mock): what is left, row by row, from the server's answers — recomputed on every read, nothing stored (stop
// half-way, open tomorrow: the same rows).
//
// Each row is judged from its own facts (an install, `enabled`, `keyId`, the key's status, the readers named, a route,
// an endpoint). An install's `problem` is only the first one the server found (`stopped` and `off` come before the key's),
// so a problem never makes another row done: a connector that is off with no key still shows its key row as left.
// 「n / m 済み」 counts the rows that matter here: a row this business does not need (`na`) is apart, and a recommended row
// (`recommended`, it runs without it) counts only once done.
import type { BrokerKeySummary, OutsideWorkRouteView, PluginListItem, PluginPackageView, PluginProblem, PluginReadScopeView, PluginRolesView, WebhookEndpointView } from '@/lib/api'
import { everyWords } from '@/lib/integrations'

/** done 済み · todo まだ（押せる） · waiting 前の準備のあと · na 要らない · recommended おすすめ（まだでも動く） */
export type SetupState = 'done' | 'todo' | 'waiting' | 'na' | 'recommended'

/** Where the row is filled in: a tab of the business's page, or one of its connector's page. */
export type SetupPlace =
  | { page: 'business'; tab: 'settings' | 'people' | 'mapping' | 'roles' | 'work' | 'steps' }
  | { page: 'connector'; tab: 'key' | 'readers' | 'events' }

export interface SetupRow {
  id: string
  label: string
  state: SetupState
  /** A short reason or value (「鍵のあと」, 「0.3.0」, 「要りません（…）」). */
  note?: string
  /** What to do, said once for the next step. */
  hint?: string
  place: SetupPlace
}

export interface SetupFacts {
  business: PluginListItem
  /** The business's connector as the list shows it; null when not on the shelf. Ignored for a business without one. */
  connector: PluginListItem | null
  /** The company's keys (`GET /broker`); null while not known. */
  keys: BrokerKeySummary[] | null
  /** The connector's readers (`PluginDetail.readScope`); null while not known. */
  readScope: PluginReadScopeView | null
  /** The business's roles; null while not known (or none declared). */
  roles: PluginRolesView['roles'] | null
  /** Whether 「見られる人」 of its records was chosen; null while not known, or when it keeps no records. */
  audienceChosen: boolean | null
  /** Its steps that start at a time and who runs each (`GET /plugins/:id/step-jobs`); null while not known or not installed. */
  stepJobs: ReadonlyArray<{ step: string; label: string; responsible: string | null }> | null
  /** This business's routes (`GET /outside-work-routes`, filtered). */
  routes: OutsideWorkRouteView[]
  /** The connector's endpoints. */
  endpoints: WebhookEndpointView[]
}

export const shownPackage = (item: PluginListItem): PluginPackageView | undefined =>
  item.versions.find((v) => v.version === item.install?.version) ?? item.versions[item.versions.length - 1]

const CONNECTOR_NOT_THERE: PluginProblem[] = ['connector-missing', 'connector-mismatch']
const KEY_PROBLEMS: PluginProblem[] = ['no-key', 'key-stopped', 'key-destination']
const MAPPING_PROBLEMS: PluginProblem[] = ['mapping-invalid', 'auto-not-acknowledged']
const ROUTE_NOT_READY = ['not-set', 'off', 'plugin-not-running', 'responsible-not-allowed']

const KEY: SetupPlace = { page: 'connector', tab: 'key' }

/**
 * The connector's own rows (its page's 「使えるまでの準備」, and the part of a business's that is its connector's):
 * 入れる · 版を選ぶ · 鍵を登録して選ぶ · 読める人を決める · オンにする.
 */
export function connectorRows(c: PluginListItem | null, keys: BrokerKeySummary[] | null, readScope: PluginReadScopeView | null,
  label: string, versionFits = true): SetupRow[] {
  const cInstall = c?.install ?? null
  const cPkg = c ? shownPackage(c) : undefined
  const rows: SetupRow[] = []
  rows.push({ id: 'connector-install', label: `つなぎ先「${label}」を入れる`, state: cInstall ? 'done' : 'todo', place: KEY,
    hint: `「${label}」の版と鍵を選んで使い始めます。` })
  const versionDone = !!cInstall && versionFits && cInstall.problem !== 'not-on-shelf' && cInstall.problem !== 'package-changed'
  rows.push({ id: 'connector-version', label: 'つなぎ先の版を選ぶ', place: KEY,
    state: !cInstall ? 'waiting' : versionDone ? 'done' : 'todo', ...(cInstall ? { note: cInstall.version } : { note: '入れたあと' }),
    hint: 'この業務が使える版を選び直します。' })

  const key = cInstall?.keyId ? keys?.find((k) => k.id === cInstall.keyId) : undefined
  // Its own facts, not the first problem the server found (`off` comes before `key-destination`): the key may go to the host.
  const keyDone = !!cInstall && !!key && key.scope === 'company' && key.service === cPkg?.service && key.status === 'active'
    && (!cPkg?.host || key.destinations.hosts.includes(cPkg.host))
    && !(cInstall.problem !== null && KEY_PROBLEMS.includes(cInstall.problem))
  rows.push({ id: 'connector-key', label: 'つなぎ先の鍵を登録して選ぶ', place: KEY,
    state: !cInstall ? 'waiting' : keyDone ? 'done' : 'todo', ...(!cInstall ? { note: '入れたあと' } : {}),
    hint: `${label} の鍵がまだ使えません。鍵を登録して選ぶと、${label} をオンにできます。` })

  // The server's rule; an older server does not say: needed, as before.
  const needsReaders = cPkg?.requiresReadScope !== false
  const readersDone = !!readScope && readScope.departmentIds.length + readScope.userIds.length > 0
  rows.push(!needsReaders
    ? { id: 'connector-readers', label: '読める人を決める', state: 'na', note: '要りません（このつなぎ先は会社の中継を通りません）', place: { page: 'connector', tab: 'readers' } }
    : { id: 'connector-readers', label: '読める人を決める', place: { page: 'connector', tab: 'readers' },
      state: !cInstall ? 'waiting' : readersDone ? 'done' : 'todo', ...(!cInstall ? { note: '入れたあと' } : {}),
      hint: '中継を通して読める部署・メンバーを選びます（だれも選ばないと、オンにできません）。' })

  const on = !!cInstall && cInstall.enabled && cInstall.problem === null
  // Readers not known (a list, without the connector's detail): the switch is not held back by them; the server says.
  const before = !cInstall || !keyDone || (needsReaders && readScope !== null && !readersDone)
  rows.push({ id: 'connector-on', label: `つなぎ先「${label}」をオンにする`, place: KEY,
    state: on ? 'done' : before ? 'waiting' : 'todo', ...(!on && before ? { note: needsReaders ? '鍵と読める人のあと' : '鍵のあと' } : {}),
    hint: `「このつなぎ先を使う」をオンにします。` })
  return rows
}

export function setupPath(f: SetupFacts): SetupRow[] {
  const rows: SetupRow[] = []
  const bInstall = f.business.install
  const bPkg = shownPackage(f.business)
  const uses = bPkg?.connector ?? null

  rows.push({ id: 'business-version', label: '業務の版を選ぶ', state: bInstall ? 'done' : 'todo', place: { page: 'business', tab: 'settings' },
    ...(bInstall ? { note: bInstall.version } : {}), hint: '「設定」で版を選んで［使い始める］を押します。' })
  rows.push({
    id: 'business-on', label: '業務をオンにする', place: { page: 'business', tab: 'settings' },
    state: !bInstall ? 'waiting' : bInstall.enabled ? 'done' : 'todo', ...(!bInstall ? { note: '版のあと' } : {}),
    hint: '「設定」で［オンにする］を押します。',
  })

  // Not chosen: it runs, and everyone sees its records (the owner must choose on purpose: never quietly the whole company).
  if (bInstall && f.audienceChosen !== null) {
    rows.push({
      id: 'audience', label: '見られる人を決める', place: { page: 'business', tab: 'people' }, state: f.audienceChosen ? 'done' : 'todo',
      ...(f.audienceChosen ? {} : { note: 'いまは全社に見えています' }), hint: 'この業務の記録が、いまは全社に見えています。見てよい人を選んでください。',
    })
  }

  let connectorOn = false
  if (uses) {
    const fits = !(bInstall && bInstall.problem !== null && CONNECTOR_NOT_THERE.includes(bInstall.problem) && f.connector?.install)
    rows.push(...connectorRows(f.connector, f.keys, f.readScope, uses.label, fits))
    const cInstall = f.connector?.install ?? null
    connectorOn = !!cInstall && cInstall.enabled && cInstall.problem === null
    if (bInstall && bInstall.problem !== null && MAPPING_PROBLEMS.includes(bInstall.problem)) {
      rows.push({ id: 'mapping', label: '読み替え表を直す', state: 'todo', place: { page: 'business', tab: 'mapping' }, hint: '「読み替え表」で直して保存します。' })
    }
  }

  if (f.roles && f.roles.length > 0) {
    const empty = f.roles.filter((r) => r.userIds.length === 0)
    // Not needed to run: an approval of a role nobody holds goes to an owner / admin (plugin-roles.md).
    rows.push({
      id: 'roles', label: '役割を決める（おすすめ）', place: { page: 'business', tab: 'roles' },
      state: !bInstall ? 'waiting' : empty.length === 0 ? 'done' : 'recommended',
      note: empty.length > 0 ? `まだ：${empty.map((r) => r.label).join('・')}` : f.roles.map((r) => `${r.label}：${r.userIds.length}人`).join('・'),
    })
  }

  // Each step that starts at a time runs only once someone is chosen to run it (the 「手順」 tab), who then accepts it in ACB.
  for (const s of f.stepJobs ?? []) {
    const chosen = s.responsible !== null
    const ready = !!bInstall?.enabled
    rows.push({
      id: `step:${s.step}`, label: `時刻で動く手順「${s.label}」：動かす人を決める`, place: { page: 'business', tab: 'steps' },
      state: chosen ? 'done' : ready ? 'todo' : 'waiting', ...(!chosen && !ready ? { note: '業務がオンになってから' } : {}),
      hint: '「手順」で動かす人を選びます。選ばれた人が ACB で受け取ると動きます。',
    })
  }

  // Each kind of work an event starts: the server's routes, else the version's declaration (not running yet).
  const kinds = new Map<string, string>()
  for (const w of bPkg?.works ?? []) if (w.startOn.length > 0) kinds.set(w.name, w.label)
  for (const r of f.routes) if (!kinds.has(r.work)) kinds.set(r.work, r.label)
  for (const [work, label] of kinds) {
    const route = f.routes.find((r) => r.work === work)
    const done = !!route && route.enabled && (route.problem === null || !ROUTE_NOT_READY.includes(route.problem))
    const ready = !!bInstall?.enabled && (!uses || connectorOn)
    rows.push({
      id: `work:${work}`, label: `知らせから始まる仕事「${label}」：担当者を決めてオン`, place: { page: 'business', tab: 'work' },
      state: done ? 'done' : ready ? 'todo' : 'waiting', ...(!done && !ready ? { note: uses ? 'つなぎ先がオンになってから' : '業務がオンになってから' } : {}),
      hint: '「仕事」で担当者を選び、「使う」をオンにします。',
    })
  }

  // An endpoint: only for a connector that takes one (the server's `intake.webhook`). One that reads its list does not need
  // it (「要りません」); one that only takes an endpoint needs it.
  const cPkg = uses && f.connector ? shownPackage(f.connector) : undefined
  if (uses && kinds.size > 0 && cPkg?.intake) {
    const polls = cPkg.intake.polls
    if (!cPkg.intake.webhook || polls.length > 0) {
      rows.push({ id: 'endpoint', label: '受け口を作る', state: 'na', place: { page: 'connector', tab: 'events' },
        note: `要りません（このつなぎ先は${polls[0] ? `${everyWords(polls[0].every)}ごとに読みにいきます` : '受け口を使いません'}）` })
    } else {
      const endpoint = f.endpoints.find((e) => e.pluginId === uses.id)
      const done = !!endpoint && endpoint.problem === null
      rows.push({ id: 'endpoint', label: '受け口を作る', place: { page: 'connector', tab: 'events' },
        state: done ? 'done' : !connectorOn ? 'waiting' : 'todo', ...(!done && !connectorOn ? { note: 'つなぎ先がオンになってから' } : {}),
        hint: '受け口を作り、URL と秘密を外のサービスに入れます。' })
    }
  }
  return rows
}

/** 「n / m 済み」: not-needed rows apart; a recommended row counts once done (then its state is `done`). */
export function progressOf(rows: SetupRow[]): { done: number; total: number } {
  const counted = rows.filter((r) => r.state !== 'na' && r.state !== 'recommended')
  return { done: counted.filter((r) => r.state === 'done').length, total: counted.length }
}

/** The one next step: the first row left that can be done now. */
export const nextStep = (rows: SetupRow[]) => rows.find((r) => r.state === 'todo') ?? null

/** The rows left to do (todo only). */
export const leftToDo = (rows: SetupRow[]) => rows.filter((r) => r.state === 'todo')

/**
 * 「いまの動き」: what stops a business that is set up, apart from the setup (shown only while it is so). The server's
 * stop of either package, a changed package, the day's cap, a failed read of the connector's list, a next person who
 * may not read.
 */
export function runningIssues(business: PluginListItem, connector: PluginListItem | null, routes: OutsideWorkRouteView[]): Array<{ id: string; problem: string; kind: 'plugin' | 'route'; label: string }> {
  const out: Array<{ id: string; problem: string; kind: 'plugin' | 'route'; label: string }> = []
  for (const [who, item] of [['business', business], ['connector', connector]] as const) {
    const p = item?.install?.problem
    if (p === 'stopped' || p === 'package-changed') out.push({ id: `${who}:${p}`, problem: p, kind: 'plugin', label: shownPackage(item!)?.label ?? item!.id })
  }
  for (const r of routes) {
    if (r.problem === 'daily-cap-reached' || r.problem === 'poll-failed' || r.problem === 'backup-not-allowed') out.push({ id: `route:${r.work}`, problem: r.problem, kind: 'route', label: r.label })
  }
  return out
}
