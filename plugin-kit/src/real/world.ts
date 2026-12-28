/**
 * A disposable test company on the core's real server (`acb-kit preview --real`, `acb-kit test`).
 *
 * Made once from the fixture (people, departments, roles, who sees the records, the plugin and its connector, the records of an
 * outside object through the server's own import and every other through its create route — a plugin in ACB only has no
 * outside service at all), then put aside as a copy of the server's data folder and of the outside service's start.
 * `reset()` stops both, puts the copy back and starts them again: every case starts from the same company in a few
 * seconds. Sessions survive a reset (they are in the copy).
 *
 * Nothing leaves this machine: the server runs with outside-guard.mjs (any non-local connection refused) and its
 * outside service goes to the sink on 127.0.0.1. Everything the world writes is under its own folder (0700).
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { reaches } from '../contract'
import { client, must, signIn, type Req, type Session } from './api'
import { importedTitleProblems, importedTypesOf, loadFixture, madeNotes, mappingOf, mappingWithPeople, sinkSeed, startMark, type Fixture } from './fixture'
import { lateWords, waitMs } from './start-wait'
import { claimPort } from './port-claim'
import { CORE, startServer, startSink, type Running } from './processes'
import { checkFolder } from '../checker'
import { MEETING_TYPE, typesWithCore } from '../sample-data'
import { makeMeetings, meetingProblems, startPracticeGoogle, type Planned } from './meetings'

/** The folders the mapping places records in (`visible_to_folder`). */
function foldersOf(mappingText: string | null): string[] {
  return [...new Set([...(mappingText ?? '').matchAll(/^\s+visible_to_folder:\s*(\S+)\s*$/gm)].map(m => m[1]).filter(f => f !== 'null'))]
}

/** The file that marks a folder as a test company's (only such a folder is emptied by the kit). */
export const WORLD_MARK = '.acb-kit-test-company'

/** What a step that needs the practice outside service gets in a plugin without a connector. */
export const NO_OUTSIDE = 'このプラグインはつなぎ先を使わない（ACB の中だけの）ので、練習用のつなぎ先はありません'

const KIT_OWNER = { id: 'kit-owner', name: 'テスト会社のオーナー（キット）', email: 'kit-owner@example.invalid' }
const COMPANY = 'テスト会社'
/** A made-up practice key (the server refuses anything else while the service goes to its practice copy). */
const PRACTICE_KEY = `pat-fake-acb-kit-${'0'.repeat(8)}`

export interface RealWorldOptions {
  /** The plugin's version folder. */
  pluginDir: string
  /** The fixture (sample.json with its `real` section). */
  fixturePath: string
  /** Other versions of the same plugin put on the shelf too (upgrade-test); the company starts on `pluginDir`'s. */
  otherVersionDirs?: string[]
  /** The core checkout the company starts on (default: the kit's own). */
  core?: string
  /** Where the world's files go (default: a new folder under the system's temp folder). */
  home?: string
  /** Keep the practice Google of the sample's meetings after the company is made (a step that asks the calendar who came). */
  keepGoogle?: boolean
  log?: (line: string) => void
}

/** The temporary folders of this process's test companies: gone with it, a signal's stop included (after its servers, processes.ts). */
const ownHomes = new Set<string>()
process.on('exit', () => { for (const d of ownHomes) rmSync(d, { recursive: true, force: true, maxRetries: 3 }) })

export interface RealWorld {
  base: string
  companyId: string
  pluginId: string
  /** Person id (the fixture's) → member id on the server. */
  userIds: Record<string, string>
  /** Sample record id → the server's record id. */
  recordIds: Record<string, string>
  /** The mark of what this company started with (`startMark`, fixture.ts). */
  start: string | null
  /** False for a plugin in ACB only: no practice outside service runs (`sink` refuses, nothing can be sent out). */
  hasOutside: boolean
  /** Sample record id → the outside object's id in the sink (empty in ACB only). */
  outsideIds: Record<string, string>
  /** Requests as this person (the fixture's id, or `kit-owner`). */
  as(person: string): Req
  /** The sink's control routes (faults, what arrived, a deal now). Refuses when `hasOutside` is false. */
  sink: Req
  /** Connections the server tried to open off this machine (refused), since the world started (resets included). */
  refusedOutside(): string[]
  /** Run one thing at a time with resets and the close (the door's requests go through it). */
  serial<T>(fn: () => Promise<T>): Promise<T>
  notes: string[]
  /** The world's folder (its data, the start's copy, the shelf, the secrets). */
  home: string
  reset(): Promise<void>
  /**
   * Stop the server and start another core checkout's on the same data, as an update of the core does (the outside
   * service keeps running). `reset()` goes back to the core the company started on.
   */
  moveCore(core: string): Promise<void>
  close(): Promise<void>
}

export async function startRealWorld(opts: RealWorldOptions): Promise<RealWorld> {
  const say = opts.log ?? (() => {})
  const start = startMark(opts.fixturePath)
  const fixture = loadFixture(opts.fixturePath)
  const check = checkFolder(opts.pluginDir, opts.fixturePath)
  const errors = check.findings.filter(f => f.severity === 'error')
  if (!check.manifest || errors.length) throw new Error(['包みに直すところがあります（acb-kit check）:', ...errors.map(f => `- ${f.where}: ${f.message}`)].join('\n'))
  const manifest = check.manifest
  const mappingText = fixture.mappingText ?? mappingOf(opts.pluginDir)
  if (manifest.uses && !mappingText) throw new Error('つなぎ先を使うプラグインには mapping.yaml（勧める読み替え表）が要ります')
  // Two forms: with a connector (its practice copy, the records by the import) or ACB only (no outside service at all).
  if (manifest.uses && !fixture.connectorDir) throw new Error('つなぎ先を使うプラグインです: 見本データの real.connector に練習用のつなぎ先の版のフォルダを書いてください')
  if (!manifest.uses && fixture.connectorDir) throw new Error('このプラグインはつなぎ先を使いません: 見本データの real.connector を消してください')
  const connectorDir = fixture.connectorDir
  const unusable = [...importedTitleProblems(fixture, importedTypesOf(manifest)), ...meetingProblems(fixture.data)]
  if (unusable.length) throw new Error([`${opts.fixturePath}:`, ...unusable.map(p => `- ${p}`)].join('\n'))
  const versionDirs = [opts.pluginDir, ...(opts.otherVersionDirs ?? [])].map(d => resolve(d))

  const home = opts.home ? resolve(opts.home) : mkdtempSync(join(tmpdir(), 'acb-kit-real-'))
  if (!opts.home) ownHomes.add(home)
  const dirs = { data: join(home, 'data'), saved: join(home, 'data-start'), shelf: join(home, 'shelf'), secrets: join(home, 'secrets') }
  const kekFile = join(dirs.secrets, 'kek')
  const seedFile = join(dirs.secrets, 'sink-seed.json')
  const authSecret = randomBytes(32).toString('base64')
  let outsideIds: Record<string, string> = {}
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    chmodSync(home, 0o700)
    // The kit's mark: only a folder holding it is ever emptied by the kit, and never while the process it names runs
    // (cli.ts clearHome).
    writeFileSync(join(home, WORLD_MARK), `${process.pid}\n`, { mode: 0o600 })
    // Its sign-ins and keys never go into the plugin's repository, whatever that repository ignores.
    writeFileSync(join(home, '.gitignore'), '*\n', { mode: 0o600 })
    for (const d of [dirs.data, dirs.shelf, dirs.secrets]) mkdirSync(d, { recursive: true, mode: 0o700 })
    mkdirSync(join(dirs.data, 'repos'), { recursive: true })
    for (const dir of versionDirs) cpSync(dir, join(dirs.shelf, basename(dir)), { recursive: true })
    writeFileSync(kekFile, randomBytes(32).toString('base64'), { mode: 0o600 })
    if (connectorDir) {
      cpSync(connectorDir, join(dirs.shelf, basename(connectorDir)), { recursive: true })
      const objects = Object.fromEntries(Object.entries(manifest.uses?.objects ?? {}).flatMap(([o, v]) => (v.recordType ? [[o, v.recordType]] : [])))
      const derived = sinkSeed(fixture, mappingText ?? '', objects, check.types)
      outsideIds = derived.outsideIds
      writeFileSync(seedFile, JSON.stringify(derived.seed), { mode: 0o600 })
    }
  } catch (err) {
    if (!opts.home) rmSync(home, { recursive: true, force: true })
    throw err
  }

  // Its own for as long as the company runs, over every restart.
  const { port, release: releasePort } = await claimPort()
  const base = `http://127.0.0.1:${port}`
  let sinkProc: (Running & { url: string }) | null = null
  let serverProc: Running | null = null
  /** Only until the company is made (meetings.ts), unless it is kept (`keepGoogle`). */
  let googleProc: (Running & { url: string; meetings: Planned[] }) | null = null
  /** Every connection refused off this machine, over every start of the server (a restart keeps them). */
  const refused: string[] = []
  const takeRefused = () => {
    if (!serverProc) return
    for (const l of serverProc.log.splice(0)) if (l.startsWith('[outside-guard] refused ')) refused.push(l.slice('[outside-guard] refused '.length))
  }
  const stopAll = async (keepGoogle = false) => {
    takeRefused()
    await serverProc?.stop()
    await sinkProc?.stop()
    if (!keepGoogle) {
      await googleProc?.stop()
      googleProc = null
    }
    takeRefused()
  }
  /** The shelf's packages (`<id>@<version>`): the plugin's versions and its connector (when it has one). */
  const shelf = [...versionDirs.map(d => basename(d)), ...(connectorDir ? [basename(connectorDir)] : [])]
  const startCore = opts.core ? resolve(opts.core) : CORE
  const startServerOf = async (core: string) => {
    serverProc = await startServer({ core, port, dataDir: dirs.data, shelfDir: dirs.shelf, kekFile, authSecret, sinkUrl: sinkProc?.url ?? null, googleUrl: googleProc?.url ?? null })
    // A restart: the company is there; its plugins are usable once the shelf is read again.
    if (ids) await shelfReady(client(base, sessions.get(KIT_OWNER.id)!), `/api/companies/${ids.companyId}`, shelf)
  }
  const startAll = async () => {
    // ACB only: no practice service, and the server gets no outside address to send to (the guard still refuses any).
    sinkProc = connectorDir ? await startSink(startCore, seedFile, PRACTICE_KEY) : null
    await startServerOf(startCore)
  }
  // The start, put aside: both processes stopped, the data folder copied (fromCopy: put back).
  const restart = async (fromCopy: boolean) => {
    try {
      await stopAll(opts.keepGoogle)
      if (fromCopy) {
        rmSync(dirs.data, { recursive: true, force: true })
        cpSync(dirs.saved, dirs.data, { recursive: true })
      } else {
        cpSync(dirs.data, dirs.saved, { recursive: true })
      }
      await startAll()
    } catch (err) {
      // Half started is not left running: whatever came up goes.
      await stopAll().catch(() => {})
      throw err
    }
  }
  /** One change of the processes at a time: a reset, a close, a request through the door (control.ts). */
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn)
    queue = run.catch(() => {})
    return run
  }

  const sessions = new Map<string, Session>()
  const notes: string[] = []
  const accounts: SeedInput['accounts'] = []
  let ids: Awaited<ReturnType<typeof seedCompany>> | undefined
  try {
    if (fixture.data.records.some(r => r.type === MEETING_TYPE)) googleProc = await startPracticeGoogle(fixture.data, base, join(dirs.secrets, 'google-seed.json'))
    await startAll()
    ids = await seedCompany({ google: googleProc, keepGoogle: opts.keepGoogle ?? false, base, shelf, fixture, mappingText, manifest, check, sessions, say, notes, outsideIds, accounts })
    if (sinkProc) notes.push(...madeNotes((await client((sinkProc as { url: string }).url, null)('GET', '/__fake/made')).body))
    await restart(false)
    writeFileSync(join(dirs.secrets, 'accounts.json'), JSON.stringify(accounts, null, 2), { mode: 0o600 })
  } catch (err) {
    // Whatever was started goes, whichever step failed.
    await stopAll().catch(() => {})
    await releasePort()
    if (!opts.home) rmSync(home, { recursive: true, force: true })
    throw err
  }

  const sinkUrl = () => {
    if (!connectorDir) throw new Error(NO_OUTSIDE)
    if (!sinkProc) throw new Error('テスト会社は止まっています')
    return sinkProc.url
  }
  let closed = false
  return {
    start,
    base,
    ...ids,
    pluginId: manifest.id,
    hasOutside: connectorDir !== null,
    outsideIds,
    notes,
    home,
    as(person: string) {
      const s = sessions.get(person)
      if (!s) throw new Error(`「${person}」はこのテスト会社にいません`)
      return client(base, s)
    },
    get sink() { return client(sinkUrl(), null) },
    refusedOutside() {
      takeRefused()
      return [...refused]
    },
    serial,
    reset: () => serial(async () => {
      if (closed) throw new Error('テスト会社は閉じています')
      await restart(true)
    }),
    moveCore: (core: string) => serial(async () => {
      if (closed) throw new Error('テスト会社は閉じています')
      takeRefused()
      await serverProc?.stop()
      takeRefused()
      await startServerOf(resolve(core))
    }),
    close: () => serial(async () => {
      if (closed) return
      closed = true
      await stopAll()
      await releasePort()
      if (!opts.home) rmSync(home, { recursive: true, force: true })
    }),
  }
}

interface SeedInput {
  /** The practice Google holding the sample's meetings (absent: the sample has none). */
  google: { url: string; meetings: Planned[] } | null
  keepGoogle: boolean
  base: string
  /** The shelf's packages (`<id>@<version>`), waited for before the first install. */
  shelf: string[]
  fixture: Fixture
  mappingText: string | null
  manifest: NonNullable<ReturnType<typeof checkFolder>['manifest']>
  check: ReturnType<typeof checkFolder>
  sessions: Map<string, Session>
  say: (line: string) => void
  notes: string[]
  outsideIds: Record<string, string>
  /** Sign-in of each account made (written 0600 to the world's folder, for the app or the admin console). */
  accounts: Array<{ email: string; password: string }>
}

/** The company through the API, as people would make it (no SQL). */
/**
 * The server reads its plugin shelf after it starts answering: wait until the company sees every package put there
 * (through the API, never the server's log wording).
 */
async function shelfReady(owner: Req, api: string, packages: string[], ms = waitMs()): Promise<void> {
  const until = Date.now() + ms
  let seen: string[] = []
  while (Date.now() < until) {
    const r = await owner('GET', `${api}/plugins`)
    const list: Array<{ versions?: Array<{ id: string; version: string }> }> = r.status === 200 ? (r.data?.plugins ?? []) : []
    seen = list.flatMap(p => (p.versions ?? []).map(v => `${v.id}@${v.version}`))
    if (packages.every(p => seen.includes(p))) return
    await new Promise(res => setTimeout(res, 100))
  }
  throw new Error(`プラグインの棚が ${ms / 1000} 秒で読まれませんでした（待った: ${packages.join(', ')} / 見えた: ${seen.join(', ') || 'なし'}）\n${lateWords(ms, null)}`)
}

async function seedCompany(i: SeedInput): Promise<{ companyId: string; userIds: Record<string, string>; recordIds: Record<string, string> }> {
  const { base, fixture, manifest, sessions, say, check } = i
  const data = fixture.data
  const password = (email: string) => {
    const pw = randomBytes(18).toString('base64url')
    i.accounts.push({ email, password: pw })
    return pw
  }

  // The kit's own owner (the fixture's people keep their roles; an owner among them is not needed).
  const ownerSession = await signIn(base, 'sign-up', { email: KIT_OWNER.email, password: password(KIT_OWNER.email), name: KIT_OWNER.name })
  sessions.set(KIT_OWNER.id, ownerSession)
  const owner = client(base, ownerSession)
  const company = must(await owner('POST', '/api/companies', { name: COMPANY }), 'テスト会社を作る')
  const companyId: string = company.id
  const api = `/api/companies/${companyId}`
  await shelfReady(owner, api, i.shelf)
  const userIds: Record<string, string> = { [KIT_OWNER.id]: ownerSession.userId }

  for (const p of data.people) {
    const role = p.role === 'owner' ? 'admin' : p.role
    if (p.role === 'owner') i.notes.push(`${p.id} はオーナーの代わりに管理者として入れました（オーナーはキットの人ひとり）`)
    const inv = must(await owner('POST', `${api}/invitations`, { role, expiresInDays: 1 }), `${p.id} を招く`)
    const email = `${p.id.toLowerCase()}@example.invalid`
    const s = await signIn(base, 'sign-up', { email, password: password(email), name: p.name }, { 'X-Invitation-Token': inv.token })
    must(await client(base, s)('POST', `/api/invitations/${inv.token}/accept`), `${p.id} が招きを受ける`)
    sessions.set(p.id, s)
    userIds[p.id] = s.userId
  }
  say(`人を入れました: ${data.people.map(p => p.id).join(', ')}`)

  // The departments of the mapping's folders (a new company has the usual ones); its department managers.
  const depts: Record<string, string> = {}
  const existing: Array<{ id: string; folder: string }> = must(await owner('GET', `${api}/departments`), '部署の一覧')
  for (const folder of foldersOf(i.mappingText)) {
    const d = existing.find(x => x.folder === folder) ?? must(await owner('POST', `${api}/departments`, { name: folder, folder }), `部署 ${folder} を作る`)
    depts[folder] = d.id
    const managers = data.people.filter(p => p.deptManager).map(p => userIds[p.id])
    if (managers.length) must(await owner('PUT', `${api}/departments/${d.id}/managers`, { userIds: managers }), `${folder} の管理役`)
  }
  must(await owner('PUT', `${api}/records/settings`, { enabled: true }), '記録をオンにする')

  // The connector with the practice key, then the business plugin (its first install turns it on).
  const connectorId = manifest.uses?.connector.id ?? null
  if (connectorId) {
    const keys = must(await owner('POST', `${api}/broker/keys`, {
      service: 'hubspot', displayName: '練習用', secret: PRACTICE_KEY,
      audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] },
    }), '練習用の鍵を登録する')
    const keyId = (keys.keys ?? []).find((k: { service: string }) => k.service === 'hubspot')?.id
    const connectorVersion = basename(fixture.connectorDir ?? '').split('@')[1]
    must(await owner('PUT', `${api}/plugins/${connectorId}`, { version: connectorVersion, keyId }), 'つなぎ先を入れる')
  }
  must(await owner('PUT', `${api}/plugins/${manifest.id}`, { version: manifest.version, keyId: null }), 'プラグインを入れる')

  if (i.mappingText !== null) {
    const detail = must(await owner('GET', `${api}/plugins/${manifest.id}`), 'プラグインの中身')
    const text = mappingWithPeople(fixture.mappingText ?? detail.mapping?.text ?? i.mappingText, data.real.outsidePeople ?? {}, p => userIds[p])
    // Automatic fields need the admin's acknowledgement; in this made-up company the kit gives it (no workflow exists).
    let saved = await owner('PUT', `${api}/plugins/${manifest.id}/mapping`, { text, acknowledgeAuto: [] })
    if (saved.status === 400 && saved.body?.code === 'AUTO_NEEDS_ACKNOWLEDGEMENT') {
      saved = await owner('PUT', `${api}/plugins/${manifest.id}/mapping`, { text, acknowledgeAuto: saved.body.fields })
    }
    must(saved, '読み替え表を保存する')
  }
  for (const [role, holders] of Object.entries(data.roles ?? {})) {
    must(await owner('PUT', `${api}/plugins/${manifest.id}/roles/${role}`, { userIds: holders.map(h => userIds[h]) }), `役割 ${role}`)
  }
  if (connectorId) {
    must(await owner('PUT', `${api}/plugins/${connectorId}/read-scope`, { departmentIds: Object.values(depts), userIds: [] }), 'つなぎ先を読める人')
    must(await owner('PUT', `${api}/plugins/${connectorId}/enabled`, { enabled: true }), 'つなぎ先をオンにする')
  }
  must(await owner('PUT', `${api}/plugins/${manifest.id}/enabled`, { enabled: true }), 'プラグインをオンにする')
  // 「見られる人」: only these people see the plugin's records (absent: the folder alone decides).
  if (data.real.audience) {
    must(await owner('PUT', `${api}/plugins/${manifest.id}/audience`, { subjects: data.real.audience.map(p => ({ type: 'user', id: userIds[p] })), revision: 0 }), '見られる人')
  }
  for (const name of Object.keys(data.settings ?? {})) i.notes.push(`設定「${name}」は入れていません（いまの本体は会社の設定値を読みません）`)

  // The records: the server's own import of the outside copy, and its create route for what lives in ACB only.
  const recordIds: Record<string, string> = {}
  /** The plugin's types and the core's: a sample may hold a record of either. */
  const types = typesWithCore(check.types)
  /**
   * A new record (imported or made) starts in its type's first state; one the sample has elsewhere is moved there by
   * the type's actions — the fewest of them, one state after another (聞き取り → 作っている → 確かめている → …) — each
   * done by a person who may (its assignee first) — the engine decides, as for anyone. Only actions a person can press
   * from the core are tried: one the AI alone does (or only a plugin's screen reaches) would be refused to everybody.
   * Null when it is there; else why it is not (the action it stopped at).
   */
  const moveTo = async (recordId: string, from: string, rec: (typeof data.records)[number]): Promise<string | null> => {
    const all = Object.entries(types.get(rec.type)?.actions ?? {}).flatMap(([name, a]) => (a.to
      ? (a.from ?? []).map(f => ({ name, from: f, to: a.to as string, pressable: reaches(a, { from: 'core', by: 'person' }) && a.who.some(w => w !== 'ai') }))
      : []))
    const moves = all.filter(m => m.pressable)
    /** The shortest way through the states (breadth first), as the states passed; null = none by these moves. */
    const wayBy = (by: typeof all): string[] | null => {
      const way = new Map<string, string[]>([[from, []]])
      for (const queue = [from]; queue.length && !way.has(rec.state);) {
        const at = queue.shift()!
        for (const m of by) if (m.from === at && !way.has(m.to)) { way.set(m.to, [...way.get(at)!, m.to]); queue.push(m.to) }
      }
      return way.get(rec.state) ?? null
    }
    const steps = wayBy(moves)
    if (!steps) {
      // Where a person is stopped on the way there: the steps only an action they cannot press makes.
      const states = [from, ...(wayBy(all) ?? [])]
      const blocked = states.slice(1).flatMap((to, n) => {
        const there = all.filter(m => m.from === states[n] && m.to === to)
        return there.some(m => m.pressable) ? [] : there.map(m => m.name)
      })
      return `人が本体の画面から押せる操作では行けません${blocked.length ? `。途中にある、AI だけ、またはプラグインの画面だけの操作: ${[...new Set(blocked)].join(', ')}` : '（そこへ行く操作が型にありません）'}`
    }
    const assignee = typeof rec.fields?.assignee === 'string' ? rec.fields.assignee : null
    const people = [...(assignee ? [assignee] : []), ...data.people.map(p => p.id).filter(p => p !== assignee), KIT_OWNER.id]
    let at = from
    for (const to of steps) {
      const names = moves.filter(m => m.from === at && m.to === to).map(m => m.name)
      const refusals = new Set<string>()
      const press = async (): Promise<boolean> => {
        for (const name of names) for (const person of people) {
          const as = client(base, sessions.get(person)!)
          const now = await as('GET', `${api}/records/item/${recordId}`)
          // Somebody who does not see the record (「見られる人」 leaves them out): the next person.
          if (now.status === 404) continue
          const seen = must(now, `${rec.id} を読む（操作 ${name}）`)
          const r = await as('POST', `${api}/records/item/${recordId}/actions/${name}`, { expectedVersion: seen.version ?? seen.record?.version, note: '見本の状態にする（キット）' })
          if (r.status < 300) return true
          refusals.add(`${name}: ${r.body?.error ?? `HTTP ${r.status}`}`)
        }
        return false
      }
      if (!(await press())) return `状態 ${at} から ${to} への操作 ${names.join(', ')} をだれもできませんでした${refusals.size ? `（${[...refusals].join(' / ')}）` : '（この記録を見られる人がいません）'}`
      at = to
    }
    return null
  }
  const placeInState = async (recordId: string, from: string, rec: (typeof data.records)[number]) => {
    const why = from === rec.state ? null : await moveTo(recordId, from, rec)
    if (why) i.notes.push(`${rec.id} を見本の状態 ${rec.state} にできませんでした: ${why}`)
  }

  // A type bound to an outside object comes in by the import; every other is made in ACB, as in a company.
  const importedTypes = importedTypesOf(manifest)
  const imported = data.records.filter(r => importedTypes.has(r.type))
  if (connectorId) {
    must(await owner('POST', `${api}/plugins/${manifest.id}/import`), '取り込む')
    for (const type of new Set(imported.map(r => r.type))) {
      const found = must(await owner('POST', `${api}/records/query`, { type, limit: 200 }), `${type} を探す`)
      if ((found.total ?? 0) > 200) throw new Error(`${type} の記録が 200 件を超えています（テスト会社の見本は 200 件まで）`)
      const items: Array<{ id: string; title: string; state: string }> = found.records ?? found.items ?? []
      for (const rec of imported.filter(r => r.type === type)) {
        const hits = items.filter(x => x.title === rec.title)
        if (hits.length !== 1) throw new Error(`${rec.id}（${rec.title}）は取り込みで ${hits.length} 件になりました（1 件のはずです）`)
        recordIds[rec.id] = hits[0].id
        await placeInState(hits[0].id, hits[0].state, rec)
      }
    }
    say(`記録を取り込みました: ${Object.keys(recordIds).length} 件`)
  }
  // Made through the server's create route, as a person makes it (here the kit's owner), for the whole company (who sees
  // it is then the plugin's 「見られる人」, real.audience) — or where its parent is, for a type that follows one
  // (`place_follows`). A linked record after its target.
  const valueOf = (kind: string, v: unknown): unknown => {
    const one = (x: unknown) => (typeof x !== 'string' ? x : kind === 'person' ? (userIds[x] ?? x) : kind === 'record' ? (recordIds[x] ?? x) : x)
    return Array.isArray(v) ? v.map(one) : one(v)
  }
  const targetsOf = (rec: (typeof data.records)[number]) => Object.values(rec.links ?? {}).flatMap(t => (Array.isArray(t) ? t : [t]))
  const pending = data.records.filter(r => !importedTypes.has(r.type) && r.type !== MEETING_TYPE)
  const toMake = pending.length
  const meetingsOf = (rec: (typeof data.records)[number]) => data.records.filter(r => r.type === MEETING_TYPE && targetsOf(rec).includes(r.id))
  /**
   * A type that only some may make (`create_who` without anyone or admin): one of the sample's holders of a role it names,
   * the record's assignee first — the kit's owner would be refused (CREATE_NOT_ALLOWED). Null: the owner may make it.
   */
  const creatorOf = (rec: (typeof data.records)[number]): Req | null => {
    const who = types.get(rec.type)?.createWho
    if (!who || who.includes('anyone') || who.includes('admin')) return null
    const holders = who.flatMap(w => (w.startsWith('role:') ? data.roles?.[w.slice('role:'.length)] ?? [] : []))
    const person = holders.find(p => p === rec.fields?.assignee) ?? holders[0]
    if (!person) throw new Error(`${rec.id} の型「${rec.type}」は create_who（${who.join(', ')}）の人しか作れませんが、見本の会社にその役割の人がいません。見本の roles に1人足すか、create_who に admin を足してください`)
    return client(base, sessions.get(person)!)
  }
  /** The kit's owner makes a record — or, for one linked to meetings, somebody who attended them all: nobody else sees a meeting. */
  const makerOf = (rec: (typeof data.records)[number]): Req => {
    const meetings = meetingsOf(rec)
    if (!meetings.length) return creatorOf(rec) ?? owner
    const all = data.people.map(p => p.id).filter(p => meetings.every(m => m.held?.attendees.includes(p)))
    const who = all.find(p => p === rec.fields?.assignee) ?? all[0]
    if (!who) throw new Error(`${rec.id} がつながる会議 ${meetings.map(m => m.id).join(', ')} の全部に出た人がいません。会議を見られる人が作るので、held.attendees に同じ人を1人足してください`)
    return client(base, sessions.get(who)!)
  }
  /** Every record whose targets are there, until none is left or the rest waits for a meeting. */
  const makeReady = async () => {
    const next = () => pending.filter(rec => targetsOf(rec).every(t => recordIds[t]))
    for (let ready = next(); ready.length; ready = next()) for (const rec of ready) {
      pending.splice(pending.indexOf(rec), 1)
      const def = types.get(rec.type)
      const fields: Record<string, unknown> = {}
      for (const [name, v] of Object.entries(rec.fields ?? {})) {
        const f = def?.fields[name]
        if (!f || f.source !== 'server' || v === null || v === undefined) continue
        // Money is written only through an approval request, never at creation (the core refuses it).
        if (f.money) { i.notes.push(`${rec.id} のお金の欄「${name}」は入れていません（お金は承認のお願いを通してだけ書けます）`); continue }
        // Likewise a field its type says is not given at creation (`on_create: refuse`): an action sets it afterwards.
        if (f.onCreate) { i.notes.push(`${rec.id} の欄「${name}」は入れていません（作る時に入れられない欄です。確かめる時は、型の操作で入れてください）`); continue }
        fields[name] = valueOf(f.kind, v)
      }
      const links = Object.fromEntries(Object.entries(rec.links ?? {}).map(([name, t]) => [name, Array.isArray(t) ? t.map(x => recordIds[x]) : recordIds[t]]))
      // What comes from a meeting is its people's: the core refuses a place for it.
      const where = (def?.placeFollows && links[def.placeFollows]) || meetingsOf(rec).length ? {} : { place: 'company' }
      const made = must(await makerOf(rec)('POST', `${api}/records/item`, { type: rec.type, title: rec.title, fields, links, ...where }), `${rec.id} を作る`)
      const created: { id: string; state: string } = made.record
      recordIds[rec.id] = created.id
      await placeInState(created.id, created.state, rec)
    }
  }
  await makeReady()
  // Then the meetings (one belongs to a まとまり that is there, and may move it on), then what links to a meeting.
  if (i.google) {
    await makeMeetings({ base, api, owner, sessions, googleUrl: i.google.url, meetings: i.google.meetings, data, recordIds, notes: i.notes, keepGoogle: i.keepGoogle })
    say(`会議を入れました: ${i.google.meetings.length} 件`)
    await makeReady()
  }
  if (pending.length) throw new Error(`つながり先がまだ無いので作れない記録があります（輪になっているか、見本にない記録を指しています）: ${pending.map(r => r.id).join(', ')}`)
  if (toMake) say(`記録を作りました: ${toMake} 件`)
  // The server stamps every change with its own clock, and the kit writes nothing behind it (no SQL).
  if (data.today) i.notes.push(`today（${data.today}）はテスト会社では使えません（サーバーは本当の日付で動きます）`)
  const aged = data.records.filter(r => r.movedDaysAgo)
  if (aged.length) i.notes.push(`movedDaysAgo はテスト会社では使えません（どの記録も、いま動いたことになります）: ${aged.map(r => r.id).join(', ')}`)
  return { companyId, userIds, recordIds }
}
