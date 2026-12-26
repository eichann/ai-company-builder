/**
 * The emergency stop's one judgement on the server (`shared/core/agent-stop.ts` `aiStopCovers`): which stop in
 * force for a member — the company's and their own, the whole AI or one kind of tool — stops which path the AI
 * reaches the server by. Every path asks it; the scan below finds the AI's ways in by what they read (the AI's
 * pass to the key broker, the AI's record token) and by what they send outside for an AI, and fails when one of
 * them does not ask, so a new path cannot skip it (F3, 12/18: one member's stop reached only some paths).
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import { AI_STOP_PATHS, AI_STOPPED_WORDS, aiStopCovers, type AiStopPath } from '../../shared/core/agent-stop'

const SRC = resolve(__dirname, '../../src')
const CORE = resolve(__dirname, '../../../shared/core')

const NONE = { all: false, tools: [] as string[] }
const ALL = { all: true, tools: [] as string[] }
const kind = (k: string) => ({ all: false, tools: [k] })

/** The decision, written out: which kinds stop each path (the whole AI stops every one). */
const DECIDED: Record<AiStopPath, string[]> = {
  'key-broker': ['mcp-external', 'web'],
  'google-relay': ['mcp-external', 'web'],
  'google-relay-write': ['mcp-external', 'web', 'write'],
  'drive-put': ['mcp-external', 'web', 'write'],
  'drive-read': ['mcp-external', 'web'],
  'consultation-token': [],
  'run-token': [],
  'plugin-operation': ['mcp-external', 'web'],
  'connector-read': ['mcp-external', 'web'],
  'unattended-run': ['mcp-external', 'web', 'write'],
  'browser': ['mcp-external', 'web'],
  'cloud-run': ['mcp-external', 'web', 'write'],
  'cloud-handover': ['mcp-external', 'web', 'write'],
  'job-step': ['mcp-external', 'web', 'write'],
}
const KINDS = ['command', 'write', 'web', 'mcp-external']

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? filesUnder(p) : p.endsWith('.ts') ? [p] : []
  })
}
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const sources = filesUnder(SRC).map(f => ({ file: relative(SRC, f), text: strip(readFileSync(f, 'utf8')) }))
const count = (text: string, re: RegExp) => [...text.matchAll(new RegExp(re.source, 'g'))].length
const ASKS = /aiStopCovers\(/

describe('止める判定は1か所で、経路ごとに何が止めるかが決まっている', () => {
  it('経路の一覧は決めたとおり（経路を足すなら、ここに何が止めるかを書く）', () => {
    expect(Object.keys(AI_STOP_PATHS).sort()).toEqual(Object.keys(DECIDED).sort())
    for (const [path, kinds] of Object.entries(DECIDED)) expect([...AI_STOP_PATHS[path as AiStopPath]].sort(), path).toEqual(kinds)
  })

  it('AI のすべてを止めると、どの経路も止まる。何も止めていなければ、どの経路も止まらない', () => {
    for (const path of Object.keys(DECIDED) as AiStopPath[]) {
      expect(aiStopCovers(ALL, path), path).toBe(true)
      expect(aiStopCovers(NONE, path), path).toBe(false)
      expect(aiStopCovers(undefined, path), path).toBe(false)
    }
  })

  it('操作の種類だけを止めると、その種類が届く経路だけが止まる（相談のトークンは AI のすべてを止めた時だけ）', () => {
    for (const [path, kinds] of Object.entries(DECIDED)) {
      for (const k of KINDS) expect(aiStopCovers(kind(k), path as AiStopPath), `${path} × ${k}`).toBe(kinds.includes(k))
    }
    // An unknown kind (a newer admin) stops nothing it was not decided for.
    expect(aiStopCovers(kind('something-new'), 'key-broker')).toBe(false)
  })

  it('社員に見せる言葉は、平らな日本語の1文（理由も、だれが止めたかも言わない）', () => {
    expect(AI_STOPPED_WORDS).toBe('管理者が AI の動きを止めています。再開されるまで使えません。')
  })
})

describe('AI がサーバーに来る経路は、どれも止める判定を通る（新しい経路が判定を飛ばすと落ちる）', () => {
  it('AI の通行証（鍵の代理人）と AI の記録のトークンを読む所は、読むたびに判定を通る', () => {
    const entrance = /brokerTokens\.(?:validate|holder)\(|\.aiTokenByHash\(/
    const readers = sources.filter(s => entrance.test(s.text))
    expect(readers.map(s => s.file).sort()).toEqual(['services/broker-relay.ts', 'services/record-ai-tokens.ts'])
    for (const s of readers) {
      expect(count(s.text, ASKS), `${s.file}: every reading of the AI's pass asks the stop`).toBeGreaterThanOrEqual(count(s.text, entrance))
    }
  })

  /** Files that send outside for an AI and do not ask themselves, each with where it is asked instead. */
  const ASKED_ELSEWHERE: Record<string, string> = {
    // Its sends take plugin-operation-checks.ts' precheck (asked before and right before the send).
    'services/plugins/plugin-operation-sending.ts': 'plugin-operation-checks.ts precheckFor',
  }

  it('AI のために外のサービスへ送る所は、判定を通る（通らない所は、どこで通るかを書いてある）', () => {
    const outside = sources.filter(s => /actor\.kind === 'ai'/.test(s.text) && /\bconnector\.|deps\.connector\b|upstream\.send\(|\bgoogle\.request\(/.test(s.text))
    const unasked = outside.filter(s => !ASKS.test(s.text)).map(s => s.file).sort()
    expect(unasked).toEqual(Object.keys(ASKED_ELSEWHERE).sort())
  })

  /**
   * Every file that creates or changes a file or document in a connected service (Google Drive, Docs, Sheets,
   * Slides) for the AI, with the path it asks and how many such writes it makes: stopping a member's 「書き込み」 must
   * stop each (owner, 12/19: Drive writes went on after #1301). A write is a request whose method is not a literal GET
   * (a literal POST / PUT / PATCH / DELETE, or a method taken from a variable, shorthand included) with one of those
   * services named near it (its api or its path). A new file that writes fails here until it asks a path that `write`
   * stops; a new write in a listed file fails the count, so whoever adds it checks that it is behind the same stop.
   */
  const FILE_WRITES: Record<string, { path: AiStopPath; writes: number; askedIn?: string }> = {
    'services/google-drive.ts': { path: 'drive-put', writes: 3 },          // keep the replaced revision, a new revision, a new file (all behind the put's fence)
    'services/google-relay.ts': { path: 'google-relay-write', writes: 1 }, // the relayed call (its method is the script's)
    // A sheet copy's write, adding ACB's tab (and the tab's read, a POST) only build the call: it leaves through the
    // relay's `coreCall`, which asks (composition wires `call` to it; a person's copy is not stopped, an AI's is).
    'adapters/google-sheet-cells.ts': { path: 'google-relay-write', writes: 3, askedIn: 'services/google-relay.ts' },
  }
  const FILE_API = /\bapi\s*:\s*(?:['"`](?:drive|docs|sheets|slides)['"`]|w\.api\b)|\/upload\/drive\/|\/drive\/v\d\/|\/v\d\/spreadsheets|\/v\d\/documents|\/v\d\/presentations/
  const WRITE_METHOD = /\bmethod\s*:\s*(?:['"`](?:POST|PUT|PATCH|DELETE)['"`]|(?!['"`])[\w.$]+)|[{,]\s*method\s*(?=[,}])/g
  const fileWrites = (text: string) => [...text.matchAll(WRITE_METHOD)].filter(m => FILE_API.test(text.slice(Math.max(0, m.index! - 600), m.index! + 600))).length
  it('AI が外のファイル・文書を作る・変える所は、どれも「書き込み」で止まる経路を聞く（書き込みを止めると止まる）', () => {
    const found = Object.fromEntries(sources.map(s => [s.file, fileWrites(s.text)] as const).filter(([, n]) => n > 0))
    expect(found).toEqual(Object.fromEntries(Object.entries(FILE_WRITES).map(([f, w]) => [f, w.writes])))
    for (const [file, { path, askedIn }] of Object.entries(FILE_WRITES)) {
      expect(AI_STOP_PATHS[path] as readonly string[], `${file}: ${path} is stopped by 書き込み`).toContain('write')
      const text = sources.find(s => s.file === (askedIn ?? file))!.text
      expect(text, `${askedIn ?? file} asks ${path}`).toMatch(new RegExp(`aiStopCovers\\([^\\n]*?'${path}'\\)`))
      if (askedIn) {
        // Asked elsewhere only while it cannot reach Google by itself and the one place that builds it hands it the relay.
        expect(sources.find(s => s.file === file)!.text, `${file} reaches Google only through what it is handed`).not.toMatch(/\bgoogle\.request\(|services\/google-client/)
        expect(sources.find(s => s.file === 'composition/google.ts')!.text, `${file}: composition hands it the relay's coreCall`).toMatch(/createGoogleSheetCells\(\{\s*call: req => googleRelay\.coreCall\(req\)/)
        expect(sources.filter(s => /createGoogleSheetCells\(/.test(s.text)).map(s => s.file), `${file} is built in one place only`).toEqual(['adapters/google-sheet-cells.ts', 'composition/google.ts'])
      }
    }
  })

  it('書き込みを見つける目は、書き方を変えても見つける（引用符、空白、method の省略、離れた api）', () => {
    const write = (args: string) => fileWrites(`const r = await google.request(c, u, ${args})`)
    expect(write(`{ api: 'docs', method, path: p }`)).toBe(1)
    expect(write(`{ api: "slides", method: "POST", path: "/v1/presentations" }`)).toBe(1)
    expect(write(`{ api:'drive',method:'DELETE',path }`)).toBe(1)
    expect(write(`{ method: m, path: '/drive/v3/files/' + id }`)).toBe(1)
    expect(write(`{ api: 'sheets', ${'x: 1, '.repeat(60)}method: verb }`)).toBe(1)
    expect(write(`{ api: 'drive', method: 'GET', path: '/drive/v3/files' }`)).toBe(0)
    expect(write(`{ api: 'calendar', method: 'POST', path: '/calendar/v3/calendars/primary/events' }`)).toBe(0)
  })

  it('一覧のどの経路も、サーバーのどこかで判定に名前を出して聞かれている', () => {
    const all = [...sources.map(s => s.text), ...filesUnder(CORE).filter(f => !f.endsWith('agent-stop.ts')).map(f => strip(readFileSync(f, 'utf8')))].join('\n')
    for (const path of Object.keys(DECIDED)) expect(all, path).toMatch(new RegExp(`aiStopCovers\\([^\\n]*?'${path}'\\)`))
  })

  it('止まっているかを自分で決める所は無い（会社全体の停止だけを見る、すべてかどうかを自分で読む）', () => {
    const own = sources.filter(s => /companyStopped|\b(?:stop|stops|policy|aiStop)\.all\b|aiStops\([^)]*\)\.(?:all|tools)\b/.test(s.text)).map(s => s.file)
    expect(own).toEqual([])
  })

  /**
   * Every place that asks, counted per file — the judgement itself or a file's own one-line wrapper of it
   * (`aiStopped(…)`, `aiStop(…)`, `stoppedForAi(…)`). One taken away fails here even where another check of the same file still stops the
   * call (the broker asks after the token, before the body and right before the call leaves); one added is
   * written here with the path it guards.
   */
  const ASK_SITES: Record<string, number> = {
    'services/ai-runs.ts': 3,              // unattended-run (claim), run-token (token, write fence)
    'services/broker-relay.ts': 4,         // key-broker: person relay hand-over, after the token, before the call, while the host resolves
    'services/google-drive.ts': 8,         // drive-put / drive-read: the wrapper (both), the put before anything and right before each write leaves (its fence), a read, a put's lookup, an attach copy before Google and again after it answered
    'services/google-relay.ts': 9,         // google-relay(-write): the wrapper (a read's and a write's), both stops, the owner lookup and the call (before and inside the client); the core's own calls (a sheet copy): a read's and a write's
    'services/plugins/plugin-calls.ts': 8,         // connector-read: the judgement in `aiStop`, asked by each read before every attempt
    'services/plugins/plugin-operation-approvals.ts': 10, // plugin-operation: the wrapper, at the start, after the account and the read, after each send (create of a record, attached create, update)
    'services/plugin-operation-checks.ts': 3,    // plugin-operation: precheck before every send, both entrances
    'services/record-ai-tokens.ts': 1,     // consultation-token
    'services/jobs.ts': 1,                 // unattended-run: 「自動の仕事」's 準備の答え says 'ai-stopped' exactly when the claim refuses (a read, not a gate)
    'services/jobs/cloud-dispatch.ts': 2,  // cloud-run: an occurrence (`mayGo`) and a 任せた仕事 (`workRefusal`) are never handed to a stopped member's runner
    'services/jobs/cloud-handover.ts': 2,
    'services/jobs/cloud-runner-connection.ts': 1, // cloud-run: a stopped member gets no page to connect their runner  // cloud-handover (the PC's ［クラウドで続ける］), job-step (the PC's run confirms a step)
    'services/jobs/cloud-runs.ts': 1,      // cloud-run: every call of the runner's own route (claim, stop, renew, skill, minutes, finish)  // cloud-run: a member whose unattended runs are stopped is never handed an occurrence
    'services/plugins/plugin-steps.ts': 2, // unattended-run: the clock begins nothing late after a meeting for a stopped member, and tells a stopped one nothing
    'services/run-waits.ts': 1,            // unattended-run: a stopped member's run ends no turn to ask a colleague (`enter`)
    'services/works/works.ts': 1,          // unattended-run: a 任せた仕事's cloud reason (cloudOf) — the offer, the claim, the renewal and the finish all ask it (runnable)
  }
  it('判定を聞く所は、ファイルごとに数えて決めたとおり（1つでも外すと落ちる）', () => {
    const asks = /aiStopCovers\(|\baiStopped\(|\bstoppedForAi\(|\baiStop\(/
    const found = Object.fromEntries(sources.filter(s => asks.test(s.text)).map(s => [s.file, count(s.text, asks)]))
    expect(found).toEqual(ASK_SITES)
  })

  /**
   * The cloud runner (クラウド実行 段階0: the mock in tests/helpers, until the real one has its own folder) is a way in
   * from outside the server: it asks the same judgement, with the unattended run's path, and reads no part of the
   * policy itself (a stop of one kind — 書き込み — must stop it as it stops the PC's claim).
   */
  it('クラウドの実行係も、止まったかを同じ判定（無人の実行の経路）で聞き、自分では決めない', () => {
    const runner = strip(readFileSync(resolve(__dirname, '../helpers/mock-cloud-runner.ts'), 'utf8'))
    expect(count(runner, /aiStopCovers\(/)).toBe(1)
    expect(runner).toMatch(/aiStopCovers\(stop, 'unattended-run'\)/)
    expect(runner).not.toMatch(/\b(?:stop|policy)\.(?:all|tools)\b/)
  })
})
