/**
 * A disposable test company on the core's real server (`acb-kit preview --real`, `acb-kit test`).
 *
 * Made once from the fixture (people, departments, roles, who sees the records, the plugin and its connector, the records through the
 * server's own import), then put aside as a copy of the server's data folder and of the outside service's start.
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
import { client, must, signIn, type Req, type Session } from './api'
import { loadFixture, mappingOf, mappingWithPeople, sinkSeed, type Fixture } from './fixture'
import { freePort, startServer, startSink, type Running } from './processes'
import { checkFolder } from '../checker'

/** The folders the mapping places records in (`visible_to_folder`). */
function foldersOf(mappingText: string | null): string[] {
  return [...new Set([...(mappingText ?? '').matchAll(/^\s+visible_to_folder:\s*(\S+)\s*$/gm)].map(m => m[1]).filter(f => f !== 'null'))]
}

/** The file that marks a folder as a test company's (only such a folder is emptied by the kit). */
export const WORLD_MARK = '.acb-kit-test-company'

const KIT_OWNER = { id: 'kit-owner', name: 'テスト会社のオーナー（キット）', email: 'kit-owner@example.invalid' }
const COMPANY = 'テスト会社'
/** A made-up practice key (the server refuses anything else while the service goes to its practice copy). */
const PRACTICE_KEY = `pat-fake-acb-kit-${'0'.repeat(8)}`

export interface RealWorldOptions {
  /** The plugin's version folder. */
  pluginDir: string
  /** The fixture (sample.json with its `real` section). */
  fixturePath: string
  /** Where the world's files go (default: a new folder under the system's temp folder). */
  home?: string
  log?: (line: string) => void
}

export interface RealWorld {
  base: string
  companyId: string
  pluginId: string
  /** Person id (the fixture's) → member id on the server. */
  userIds: Record<string, string>
  /** Sample record id → the server's record id. */
  recordIds: Record<string, string>
  /** Sample record id → the outside object's id in the sink. */
  outsideIds: Record<string, string>
  /** Requests as this person (the fixture's id, or `kit-owner`). */
  as(person: string): Req
  /** The sink's control routes (faults, what arrived, a deal now). */
  sink: Req
  /** Connections the server tried to open off this machine (refused), since the world started (resets included). */
  refusedOutside(): string[]
  /** Run one thing at a time with resets and the close (the door's requests go through it). */
  serial<T>(fn: () => Promise<T>): Promise<T>
  notes: string[]
  /** The world's folder (its data, the start's copy, the shelf, the secrets). */
  home: string
  reset(): Promise<void>
  close(): Promise<void>
}

export async function startRealWorld(opts: RealWorldOptions): Promise<RealWorld> {
  const say = opts.log ?? (() => {})
  const fixture = loadFixture(opts.fixturePath)
  const check = checkFolder(opts.pluginDir, opts.fixturePath)
  const errors = check.findings.filter(f => f.severity === 'error')
  if (!check.manifest || errors.length) throw new Error(['包みに直すところがあります（acb-kit check）:', ...errors.map(f => `- ${f.where}: ${f.message}`)].join('\n'))
  const manifest = check.manifest
  const mappingText = mappingOf(opts.pluginDir)
  if (manifest.uses && !mappingText) throw new Error('つなぎ先を使うプラグインには mapping.yaml（勧める読み替え表）が要ります')

  const home = opts.home ? resolve(opts.home) : mkdtempSync(join(tmpdir(), 'acb-kit-real-'))
  const dirs = { data: join(home, 'data'), saved: join(home, 'data-start'), shelf: join(home, 'shelf'), secrets: join(home, 'secrets') }
  const kekFile = join(dirs.secrets, 'kek')
  const seedFile = join(dirs.secrets, 'sink-seed.json')
  const authSecret = randomBytes(32).toString('base64')
  let outsideIds: Record<string, string>
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    chmodSync(home, 0o700)
    // The kit's mark: only a folder holding it is ever emptied by the kit, and never while the process it names runs
    // (cli.ts clearHome).
    writeFileSync(join(home, WORLD_MARK), `${process.pid}\n`, { mode: 0o600 })
    for (const d of [dirs.data, dirs.shelf, dirs.secrets]) mkdirSync(d, { recursive: true, mode: 0o700 })
    mkdirSync(join(dirs.data, 'repos'), { recursive: true })
    cpSync(opts.pluginDir, join(dirs.shelf, basename(resolve(opts.pluginDir))), { recursive: true })
    cpSync(fixture.connectorDir, join(dirs.shelf, basename(fixture.connectorDir)), { recursive: true })
    writeFileSync(kekFile, randomBytes(32).toString('base64'), { mode: 0o600 })

    const objects = Object.fromEntries(Object.entries(manifest.uses?.objects ?? {}).flatMap(([o, v]) => (v.recordType ? [[o, v.recordType]] : [])))
    const derived = sinkSeed(fixture, mappingText ?? '', objects)
    outsideIds = derived.outsideIds
    writeFileSync(seedFile, JSON.stringify(derived.seed), { mode: 0o600 })
  } catch (err) {
    if (!opts.home) rmSync(home, { recursive: true, force: true })
    throw err
  }

  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  let sinkProc: (Running & { url: string }) | null = null
  let serverProc: Running | null = null
  /** Every connection refused off this machine, over every start of the server (a restart keeps them). */
  const refused: string[] = []
  const takeRefused = () => {
    if (!serverProc) return
    for (const l of serverProc.log.splice(0)) if (l.startsWith('[outside-guard] refused ')) refused.push(l.slice('[outside-guard] refused '.length))
  }
  const stopAll = async () => {
    takeRefused()
    await serverProc?.stop()
    await sinkProc?.stop()
    takeRefused()
  }
  /** The shelf's packages (`<id>@<version>`): the plugin and its connector. */
  const shelf = [basename(resolve(opts.pluginDir)), basename(fixture.connectorDir)]
  const startAll = async () => {
    sinkProc = await startSink(seedFile, PRACTICE_KEY)
    serverProc = await startServer({ port, dataDir: dirs.data, shelfDir: dirs.shelf, kekFile, authSecret, sinkUrl: sinkProc.url })
    // A restart: the company is there; its plugins are usable once the shelf is read again.
    if (ids) await shelfReady(client(base, sessions.get(KIT_OWNER.id)!), `/api/companies/${ids.companyId}`, shelf)
  }
  // The start, put aside: both processes stopped, the data folder copied (fromCopy: put back).
  const restart = async (fromCopy: boolean) => {
    try {
      await stopAll()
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
    await startAll()
    ids = await seedCompany({ base, shelf, fixture, mappingText, manifest, check, sessions, say, notes, outsideIds, accounts })
    await restart(false)
    writeFileSync(join(dirs.secrets, 'accounts.json'), JSON.stringify(accounts, null, 2), { mode: 0o600 })
  } catch (err) {
    // Whatever was started goes, whichever step failed.
    await stopAll().catch(() => {})
    if (!opts.home) rmSync(home, { recursive: true, force: true })
    throw err
  }

  const sinkUrl = () => {
    if (!sinkProc) throw new Error('テスト会社は止まっています')
    return sinkProc.url
  }
  let closed = false
  return {
    base,
    ...ids,
    pluginId: manifest.id,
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
    close: () => serial(async () => {
      if (closed) return
      closed = true
      await stopAll()
      if (!opts.home) rmSync(home, { recursive: true, force: true })
    }),
  }
}

interface SeedInput {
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
async function shelfReady(owner: Req, api: string, packages: string[], ms = 30_000): Promise<void> {
  const until = Date.now() + ms
  let seen: string[] = []
  while (Date.now() < until) {
    const r = await owner('GET', `${api}/plugins`)
    const list: Array<{ versions?: Array<{ id: string; version: string }> }> = r.status === 200 ? (r.data?.plugins ?? []) : []
    seen = list.flatMap(p => (p.versions ?? []).map(v => `${v.id}@${v.version}`))
    if (packages.every(p => seen.includes(p))) return
    await new Promise(res => setTimeout(res, 100))
  }
  throw new Error(`プラグインの棚が ${ms / 1000} 秒で読まれませんでした（待った: ${packages.join(', ')} / 見えた: ${seen.join(', ') || 'なし'}）`)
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
    const connectorVersion = basename(fixture.connectorDir).split('@')[1]
    must(await owner('PUT', `${api}/plugins/${connectorId}`, { version: connectorVersion, keyId }), 'つなぎ先を入れる')
  }
  must(await owner('PUT', `${api}/plugins/${manifest.id}`, { version: manifest.version, keyId: null }), 'プラグインを入れる')

  if (i.mappingText !== null) {
    const detail = must(await owner('GET', `${api}/plugins/${manifest.id}`), 'プラグインの中身')
    const text = mappingWithPeople(detail.mapping?.text ?? i.mappingText, data.real.outsidePeople ?? {}, p => userIds[p])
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

  // The records: the server's own import of the outside copy.
  const recordIds: Record<string, string> = {}
  /**
   * The import makes every record in its type's first state; one the sample has elsewhere is moved there by one of
   * the type's actions, done by a person who may (its assignee first) — the engine decides, as for anyone.
   */
  const moveTo = async (recordId: string, from: string, rec: (typeof data.records)[number]): Promise<boolean> => {
    const type = check.types[rec.type]
    const actions = Object.entries(type?.actions ?? {}).filter(([, a]) => a.to === rec.state && (a.from ?? []).includes(from))
    const assignee = typeof rec.fields?.assignee === 'string' ? rec.fields.assignee : null
    const people = [...(assignee ? [assignee] : []), ...data.people.map(p => p.id).filter(p => p !== assignee)]
    for (const [name] of actions) {
      for (const person of people) {
        const as = client(base, sessions.get(person)!)
        const now = must(await as('GET', `${api}/records/item/${recordId}`), '記録を読む')
        const r = await as('POST', `${api}/records/item/${recordId}/actions/${name}`, { expectedVersion: now.version ?? now.record?.version, note: '見本の状態にする（キット）' })
        if (r.status < 300) return true
      }
    }
    return false
  }
  if (connectorId) {
    must(await owner('POST', `${api}/plugins/${manifest.id}/import`), '取り込む')
    for (const type of new Set(data.records.map(r => r.type))) {
      const found = must(await owner('POST', `${api}/records/query`, { type, limit: 200 }), `${type} を探す`)
      if ((found.total ?? 0) > 200) throw new Error(`${type} の記録が 200 件を超えています（テスト会社の見本は 200 件まで）`)
      const items: Array<{ id: string; title: string; state: string }> = found.records ?? found.items ?? []
      for (const rec of data.records.filter(r => r.type === type)) {
        const hits = items.filter(x => x.title === rec.title)
        if (hits.length !== 1) throw new Error(`${rec.id}（${rec.title}）は取り込みで ${hits.length} 件になりました（1 件のはずです）`)
        const hit = hits[0]
        recordIds[rec.id] = hit.id
        if (hit.state !== rec.state && !(await moveTo(hit.id, hit.state, rec))) {
          i.notes.push(`${rec.id} の状態は ${hit.state} のままです（見本は ${rec.state}。そこへ動かす操作をだれもできませんでした）`)
        }
      }
    }
  }
  say(`記録を取り込みました: ${Object.keys(recordIds).length} 件`)
  return { companyId, userIds, recordIds }
}
