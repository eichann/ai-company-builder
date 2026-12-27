// The guardrails of shared/guardrails (gates.mjs says what they are for). Run by the "Lint (changed
// files)" job: node --test shared/guardrails/guardrails-checks.mjs (not named *.test.mjs: the server's vitest
// would find it through the server/shared link and run it as an empty vitest file).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { GATES, GUARDED_TYPES } from './gates.mjs'
import guardrails from './eslint-rule.mjs'
import { findUnguarded, countsOf, serverProgram, consoleUsesIn, countsByBaseScript, browserMiddleIn, findBrowserMiddle, notMiddle } from './unguarded-calls.mjs'
import { compareToBaseline } from '../design-tokens/design-lint.mjs'
import { findExceptions, noteProblem } from './rule-map.mjs'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(DIR, '..', '..')
const serverRequire = createRequire(path.join(ROOT, 'server', 'package.json'))
const { ESLint } = serverRequire('eslint')
const tseslint = serverRequire('typescript-eslint')
const ts = serverRequire('typescript')

const HEADER = /^\/\/ これを外すと起きる事故：\S.*（#\d+(?:・#\d+)*）$/u
const headerOk = text => HEADER.test(text.split('\n')[0])

test('ゲートのファイルは、先頭に「これを外すと起きる事故：…（#番号）」を書いている', () => {
  assert.ok(GATES.length > 0)
  const missing = []
  for (const g of GATES) {
    const file = path.join(ROOT, g.file)
    assert.ok(fs.existsSync(file), `${g.file} is listed as a gate but does not exist`)
    if (!headerOk(fs.readFileSync(file, 'utf8'))) missing.push(g.file)
  }
  assert.deepEqual(missing, [], 'start each with one line: // これを外すと起きる事故：<what goes wrong>（#<PR or issue>）')
})

test('the header check refuses a file without the line, one without a number and one with it further down (self-test)', () => {
  assert.equal(headerOk('// これを外すと起きる事故：ログに中身が出る（#1278）\n/**'), true)
  assert.equal(headerOk('// これを外すと起きる事故：二重に送る（#1271・#1285）\n'), true)
  assert.equal(headerOk('/**\n * The logger\n */'), false)
  assert.equal(headerOk('// これを外すと起きる事故：ログに中身が出る\n'), false)
  assert.equal(headerOk('/** x */\n// これを外すと起きる事故：ログに中身が出る（#1278）\n'), false)
})

test('a guarded type name belongs to one gate file, and every gate file is listed once', () => {
  const dir = path.join(DIR, 'gates')
  assert.deepEqual(fs.readdirSync(dir).filter(f => !f.endsWith('.mjs')), [], 'gates/ holds only registrations (<name>.mjs)')
  for (const g of GATES) {
    assert.ok(typeof g.file === 'string' && Array.isArray(g.types), `gates/${g.registeredIn}: export default { file, types }`)
    assert.equal(g.registeredIn, `${path.basename(g.file).replace(/\.[^.]+$/, '')}.mjs`, `gates/${g.registeredIn} is named after its gate file`)
  }
  const names = GATES.flatMap(g => g.types)
  assert.equal(new Set(names).size, names.length)
  assert.equal(new Set(GATES.map(g => g.file)).size, GATES.length)
  for (const [name, file] of Object.entries(GUARDED_TYPES)) assert.ok(GATES.some(g => g.file === file && g.types.includes(name)))
})

const FIXTURES = path.join(DIR, 'fixtures')
async function lintFixture(file, types, rule = 'no-cast-into-guarded-type') {
  const eslint = new ESLint({
    cwd: FIXTURES,
    overrideConfigFile: true,
    overrideConfig: [{
      files: ['**/*.ts'],
      languageOptions: { parser: tseslint.parser, parserOptions: { project: path.join(FIXTURES, 'tsconfig.json'), tsconfigRootDir: FIXTURES } },
      plugins: { guardrails },
      rules: { [`guardrails/${rule}`]: ['error', { types }] },
    }],
  })
  const [result] = await eslint.lintFiles([path.join(FIXTURES, file)])
  return result.messages
}
const markedLines = (file, mark) => fs.readFileSync(path.join(FIXTURES, file), 'utf8').split('\n')
  .flatMap((l, i) => (l.includes(`// ${mark}`) ? [i + 1] : []))

test('守りの型は、ゲートのファイルの外で as・any・! を使って作れない（試験用の型で）', async () => {
  const types = { CheckedFixture: 'shared/guardrails/fixtures/gate.ts' }
  const messages = await lintFixture('elsewhere.ts', types)
  assert.deepEqual(messages.filter(m => !m.ruleId), [], 'the fixture parses with type information')
  const reported = [...new Set(messages.map(m => m.line))].sort((a, b) => a - b)
  assert.deepEqual(reported, markedLines('elsewhere.ts', 'CHEAT'))
  assert.ok(messages.every(m => m.ruleId === 'guardrails/no-cast-into-guarded-type' && m.message.includes('shared/guardrails/fixtures/gate.ts')))
  // The gate file itself makes one with a cast: allowed there only.
  assert.deepEqual(await lintFixture('gate.ts', types), [])
  // An empty list (today's) reports nothing.
  assert.deepEqual(await lintFixture('elsewhere.ts', {}), [])
})

test('守りの型の switch は、default では済ませず、どの場合も case に書く（試験用の型で）', async () => {
  const types = { CheckedSendOutcome: 'shared/guardrails/fixtures/gate.ts', CheckedState: 'shared/guardrails/fixtures/gate.ts' }
  const rule = 'exhaustive-switch-on-guarded-type'
  const messages = await lintFixture('switches.ts', types, rule)
  assert.deepEqual(messages.filter(m => !m.ruleId), [], 'the fixture parses with type information')
  const reported = [...new Set(messages.map(m => m.line))].sort((a, b) => a - b)
  assert.deepEqual(reported, markedLines('switches.ts', 'CHEAT'))
  assert.ok(messages.every(m => m.ruleId === `guardrails/${rule}`))
  assert.match(messages.find(m => m.line === markedLines('switches.ts', 'CHEAT')[1]).message, /Missing: undefined\./)
  assert.deepEqual(await lintFixture('switches.ts', {}, rule), [])
})

test('the server and the app lint their code with the guarded types of gates.mjs (and the server with the typed rules)', async () => {
  for (const [pkg, file] of [['server', 'src/services/records.ts'], ['client', 'electron/private-read-guard.ts']]) {
    const eslint = new ESLint({ cwd: path.join(ROOT, pkg) })
    const config = await eslint.calculateConfigForFile(path.join(ROOT, pkg, file))
    const [level, options] = config.rules['guardrails/no-cast-into-guarded-type']
    assert.equal(level, 2, `${pkg}: the rule is an error`)
    assert.deepEqual(options, { types: GUARDED_TYPES })
    assert.deepEqual(config.rules['guardrails/exhaustive-switch-on-guarded-type'], [2, { types: GUARDED_TYPES }], `${pkg}: the switch rule is an error`)
    if (pkg === 'server') {
      assert.equal(config.rules['@typescript-eslint/no-floating-promises'][0], 2)
      assert.equal(config.rules['@typescript-eslint/switch-exhaustiveness-check'][0], 2)
    }
  }
})

test('the app holds new files (LINT_NEW_FILES) to the typed rules, and only them', async () => {
  const before = process.env.LINT_NEW_FILES
  try {
    process.env.LINT_NEW_FILES = 'electron/brand-new.ts\nsrc/[id].ts\n'
    // A fresh import of the config sees the variable (ESLint caches a config file per path, so import it directly).
    const { default: config } = await import(`../../client/eslint.config.mjs?new=${Date.now()}`)
    const eslint = new ESLint({ cwd: path.join(ROOT, 'client'), overrideConfigFile: true, baseConfig: config })
    const ruleOf = async f => (await eslint.calculateConfigForFile(path.join(ROOT, 'client', f))).rules['@typescript-eslint/no-floating-promises']?.[0]
    assert.equal(await ruleOf('electron/brand-new.ts'), 2)
    assert.equal(await ruleOf('src/[id].ts'), 2, 'a name with glob characters is that file')
    assert.notEqual(await ruleOf('src/i.ts'), 2, 'and not the files the glob would match')
    assert.notEqual(await ruleOf('electron/private-read-guard.ts'), 2)
    process.env.LINT_NEW_FILES = ''
    const { default: none } = await import(`../../client/eslint.config.mjs?none=${Date.now()}`)
    assert.equal(none.filter(b => b.rules?.['@typescript-eslint/no-floating-promises']).length, 0)
  } finally {
    if (before === undefined) delete process.env.LINT_NEW_FILES
    else process.env.LINT_NEW_FILES = before
  }
})

test('the counter finds raw console calls, record reads through any name, local send outcomes and send kinds judged by hand (self-test)', () => {
  const fake = path.join(ROOT, 'server', 'src', 'services', '__guardrails_fixture__.ts')
  const source = [
    "import { recordReader, type RecordReader } from './record-access'",
    "type Outcome = 'sent' | 'not-sent' | 'unknown'",
    'export function f(r: RecordReader, row: Parameters<RecordReader["record"]>[0], o: Outcome) {',
    '  console.log(o)',
    '  const alias = r',
    '  const read = alias.record(row) || r.stub(row)',
    '  const notAReader = { record: (_: unknown) => true }',
    '  const { record } = r',
    '  const { error } = console',
    '  console["warn"](o)',
    '  return [read, notAReader.record(row), recordReader, [row].filter(r.record), r["stub"](row), record(row), error]',
    '}',
    "import type { SendFailureKind } from '../../shared/core/send-outcome'",
    'export function g(r: { ok: false; kind: SendFailureKind }, k: Exclude<SendFailureKind, "refused">, plain: "unknown" | "x") {',
    "  if (r.kind === 'unknown' || 'server-error' === r.kind || plain === 'unknown') return 1",
    "  switch (k) { case 'unknown': return 2; default: return r.kind === 'refused' ? 3 : 4 }",
    '}',
    'export function h(r: { ok: false; kind: SendFailureKind }) {',
    "  const k = r.kind; const { kind } = r",
    "  return [k === 'unknown', kind === 'server-error', r['kind'] === 'unknown', ['unknown', 'server-error'].includes(r.kind), ['refused'].includes(r.kind)]",
    '}',
    "import { memberNow, type Member } from './access'",
    "export const byHand: Member = { companyId: 'a', userId: 'u', role: 'owner' }",
    "export const spread = (m: Member): Member[] => [{ ...m, role: 'admin' }, memberNow(() => 'member', 'a', 'u') ?? m]",
    "export const notAMember = { companyId: 'a', userId: 'u', role: 'owner' }",
    "export const inferred = (r: 'owner' | 'admin' | 'member') => [{ companyId: 'a', userId: 'u', role: r }, { companyId: 'a', userId: 'u', role: 'manager' }]",
    "export const inferredSpread = (m: { companyId: string; userId: string }, role: 'admin') => [{ ...m, role }, { ...m }]",
    "export const keptFirst = (m: Member, recordsWithin: ReadonlySet<string>) => { const kept = { ...m, recordsWithin }; return [kept, { ...m }, { ...m, name: 'x' }] }",
    'export const d1 = new Date(0).toISOString().slice(0, 10)',
    'export const d2 = new Date(0).toISOString().substring(0, 10)',
    'export const d3 = new Date(0).toISOString().substr(0, 10)',
    "export const notCounted = ['2026-12-20T08:00'.slice(0, 10), new Date(0).toISOString().slice(0, 7), new Date(0).toISOString().slice(1, 10)]",
    "export const s1 = (o: { state: string }) => (o.state === 'sent-unknown' ? 'unknown' : 'done')",
    "export const s2 = (o: { state: string }) => { switch (o.state) { case 'external-ok': return 1; default: return ['sent-unknown'].includes(o.state) } }",
    "export const written = { state: 'sent-unknown' }",
  ].join('\n')
  const configPath = path.join(ROOT, 'server', 'tsconfig.json')
  const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })
  const host = ts.createCompilerHost(config.options)
  const getSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (name, lang, ...rest) => (path.resolve(name) === fake ? ts.createSourceFile(name, source, lang) : getSourceFile(name, lang, ...rest))
  const fileExists = host.fileExists.bind(host)
  host.fileExists = name => path.resolve(name) === fake || fileExists(name)
  const program = ts.createProgram({ rootNames: [fake], options: config.options, host })
  const found = findUnguarded(program, { inFile: f => path.resolve(f) === fake })
  assert.deepEqual(found.map(x => `${x.line} ${x.kind}`).sort(), [
    '10 console', '11 record-read-boolean', '11 record-read-boolean',
    '15 send-kind-judged', '15 send-kind-judged', '16 send-kind-judged', '2 send-outcome-union',
    '20 send-kind-judged', '20 send-kind-judged', '20 send-kind-judged', '20 send-kind-judged',
    '23 member-by-hand', '24 member-by-hand', '26 member-by-hand', '27 member-by-hand', '28 member-by-hand',
    '29 utc-day', '30 utc-day', '31 utc-day',
    '33 stored-write-judged', '34 stored-write-judged', '34 stored-write-judged',
    '4 console', '6 record-read-boolean', '6 record-read-boolean', '8 record-read-boolean', '9 console',
  ])
})

test('the counter finds the app main process\'s raw console uses; its logger and a file\'s own `console` are not counted (self-test)', () => {
  const lines = (file, text) => consoleUsesIn(path.join(ROOT, file), text, file).map(x => x.line)
  const source = [
    "import { appLog } from './app-log'",
    'const log = deps.log ?? console',
    "console.warn('x')",
    'const { error } = console',
    "globalThis.console.log('x')",
    'const o = { console: 1, log: appLog }',
    "o.console; console['info']('x')",
  ].join('\n')
  assert.deepEqual(lines('client/electron/features/x/ipc.ts', source), [2, 3, 4, 5, 7])
  assert.deepEqual(lines('client/electron/app-log.ts', source), [])
  assert.deepEqual(lines('client/electron/x.ts', 'const console = fake\nconsole.log(1)'), [])
})

/**
 * The mail, received-message and thread reads (#1270 F01): their records are read through readable-row.ts `readRow`, which
 * returns a checked row, never through RecordReader.record / .stub's true / false. What is left, each with its reason;
 * a new boolean read in one of these files fails here even when one went away elsewhere (the ratchet alone would allow
 * that). A new file that reads mail adds to the ratchet's count instead (unguarded-calls.mjs).
 */
const MAIL_READ_FILES = {
  'server/src/services/mail/contact-threads.ts': 0,
  'server/src/services/mail/threads.ts': 0,
  'server/src/services/mail/mail-reading.ts': 0,
  // continueThread's `mayName` and receive's `reporterReads`: whether someone else's 返事のお願い / やりとり may be moved by
  // a message they reported — a decision of the intake, nothing of it is shown or returned.
  // 理由: the intake's own decision, not a read shown to anyone 期限: 2027-03-19 承認: 未
  'server/src/services/mail/inbox-intake.ts': 2,
}

test('メールの読み出しのファイルに true/false の読み方を足すと落ちる（読み出しは確かめた行を返す関数を通す）', () => {
  const found = findUnguarded(serverProgram(), { inFile: f => Object.keys(MAIL_READ_FILES).some(m => path.resolve(f) === path.join(ROOT, m) || f.endsWith(m)) })
  const counts = Object.fromEntries(Object.keys(MAIL_READ_FILES).map(f => [f, found.filter(x => x.file === f && x.kind === 'record-read-boolean').length]))
  assert.deepEqual(counts, MAIL_READ_FILES, found.filter(x => x.kind === 'record-read-boolean').map(x => `${x.file}:${x.line} ${x.text}`).join('\n'))
})

test('守りの例外には「理由・期限・承認」がいる。ないもの・期限切れは落ち、守りでない lint の例外は数えない（self-test）', () => {
  const note = '理由: x 期限: 2027-03-19 承認: 未'
  const texts = {
    'a.ts': [
      `// eslint-disable-next-line guardrails/no-cast-into-guarded-type -- ${note}`,
      '// 理由: the note may sit on the line above 期限: 2027-03-19 承認: オーナー',
      '// eslint-disable-next-line no-restricted-syntax',
      '/* eslint-disable */',
      '// eslint-disable-next-line no-control-regex',
      '// eslint-disable-next-line @typescript-eslint/no-floating-promises -- 理由: x 期限: 2026-01-01 承認: オーナー',
    ].join('\n'),
    'gate.ts': '// eslint-disable-next-line no-control-regex',
    'shared/guardrails/unguarded-calls-baseline.txt': '# counts\na.ts console=1\n',
    // Each allowance to raise the service areas' baseline is an exception of its own (a line, not the file).
    'server/tests/unit/service-areas-allowances.txt': `# how to write one\n\nedge jobs→records +1  # ${note}\nentry records a#y  # 理由: x 期限: 2026-12-18 承認: オーナー\n`,
  }
  const found = findExceptions(texts, new Set(['gate.ts']), '2026-12-19').map(e => `${e.file}:${e.line} ${e.problem ? 'bad' : 'ok'}`)
  assert.deepEqual(found, ['a.ts:1 ok', 'a.ts:3 ok', 'a.ts:4 bad', 'a.ts:6 bad', 'gate.ts:1 bad', 'shared/guardrails/unguarded-calls-baseline.txt:1 bad',
    'server/tests/unit/service-areas-allowances.txt:3 ok', 'server/tests/unit/service-areas-allowances.txt:4 bad'])
  assert.equal(noteProblem([`// ${note.replace('2027-03-19', '2026-12-19')}`], '2026-12-19'), null, 'the last day still counts')
})

test('a count that grows fails; one that only moves between files does not (the design lint\'s comparison)', () => {
  const base = countsOf([{ file: 'a.ts', kind: 'console' }, { file: 'a.ts', kind: 'console' }])
  assert.equal(compareToBaseline(countsOf([...Array(3)].map(() => ({ file: 'a.ts', kind: 'console' }))), base).grown.length, 1)
  const moved = compareToBaseline(countsOf([{ file: 'a.ts', kind: 'console' }, { file: 'b.ts', kind: 'console' }]), base)
  assert.equal(moved.grown.length, 0)
  assert.equal(moved.moved.length, 1)
})

test('when the counting changes, the base commit\'s own counting is run on this tree, from a copy that is removed after (4原則の点検 2回目 #9)', async () => {
  // A stand-in for the base's script: its rules found two console calls in one file.
  const base = `export const findUnguarded = () => [{ file: 'a.ts', kind: 'console' }, { file: 'a.ts', kind: 'console' }]
export const serverProgram = () => null
export const countsOf = found => { const c = {}; for (const x of found) { c[x.file] ??= {}; c[x.file][x.kind] = (c[x.file][x.kind] ?? 0) + 1 } return c }
`
  const counts = await countsByBaseScript(base)
  assert.deepEqual(counts, { 'a.ts': { console: 2 } })
  // Against the base's baseline of one, that is growth the new counting cannot excuse.
  assert.deepEqual(compareToBaseline(counts, { 'a.ts': { console: 1 } }).grown.map(g => `${g.file} ${g.rule} ${g.before}→${g.now}`), ['a.ts console 1→2'])
  assert.deepEqual(fs.readdirSync(DIR).filter(f => f.startsWith('.unguarded-calls-base-')), [])
})

const MIDDLE_FILE = 'client/shared/browser-x.ts'
const TOOL_FILE = 'client/electron/browser-request/x-tool.ts'
// One of each way a rule in the middle of browser work is written; [kind, file, text].
const MIDDLE_RULES = [
  ['browser-word-pattern', MIDDLE_FILE, "const isTotal = (s: string) => /合計|小計/.test(s)"],
  ['browser-word-pattern', MIDDLE_FILE, "const YEN = /^¥\\d+$/"],
  ['browser-word-pattern', MIDDLE_FILE, "const ESCAPED = /\\u5186$/"],
  ['browser-word-pattern', MIDDLE_FILE, "const KANA = /^\\p{Script=Katakana}+$/u"],
  ['browser-word-pattern', MIDDLE_FILE, "const DAY = new RegExp('月$')"],
  ['browser-word-pattern', MIDDLE_FILE, "const U = '千円'\nconst UNIT = new RegExp(`${U}$`)"],
  ['browser-word-pattern', MIDDLE_FILE, "const U = ['千円', '万円']\nconst UNIT = RegExp(U.join('|'))"],
  ['browser-word-pattern', MIDDLE_FILE, 'const WHEN = String.raw`\\d{1,2}月`'],
  ['browser-word-pattern', MIDDLE_FILE, "const rows = `(() => { const n = ${1}\nreturn /合計/.test(document.title) })()`"],
  ['browser-word-list', MIDDLE_FILE, "const sums = (s: string) => ['合計', '小計'].includes(s)"],
  ['browser-word-list', MIDDLE_FILE, "const SUMS = new Set(['合計', '小計'])\nconst is = (s: string) => SUMS.has(s)"],
  ['browser-word-list', MIDDLE_FILE, "const SUMS = ['合計', 'total'] as const\nconst is = (s: string) => SUMS.some(w => s.includes(w))"],
  ['browser-word-pattern', MIDDLE_FILE, "const s = `(async () => {\nreturn /合計/.test(document.title) })()`"],
  ['browser-word-pattern', MIDDLE_FILE, "function f() { const u = '円'; return new RegExp(u) }\nfunction g() { const u = 'kg'; return u }"],
  ['browser-word-list', MIDDLE_FILE, "const SUMS = ['合計', '小計'] as const\nconst is = (s: string) => (SUMS as readonly string[]).includes(s)"],
  ['browser-word-list', MIDDLE_FILE, "const O = { sums: ['合計'] }\nconst is = (s: string) => O.sums.includes(s)"],
  ['browser-tool-arg', TOOL_FILE, "export const xSchema = z.object({ task: z.string() })"],
  ['browser-tool-arg', TOOL_FILE, "const fields = { unit: z.string() }\nexport const xSchema = z.object(fields)"],
  ['browser-tool-arg', TOOL_FILE, "export const ySchema = xSchema.extend({ unit: z.string() })"],
]

test('ブラウザ操作の「中」に、アプリの決まり（日本語の形・語の並び・道具の欄）が1つ増えると落ち、減ると落ちない', () => {
  for (const [kind, file, text] of MIDDLE_RULES) {
    const one = browserMiddleIn(file, text)
    assert.deepEqual(one.map(x => x.kind), [kind], text)
    // The same rule once more under other names, beside what the baseline holds.
    const two = countsOf([...one, ...browserMiddleIn(file, text)])
    assert.deepEqual(compareToBaseline(two, countsOf(one)).grown.map(g => `${g.rule} ${g.before}→${g.now}`), [`${kind} 1→2`], text)
    assert.deepEqual(compareToBaseline(countsOf(one), two).grown, [], text)
  }
  assert.deepEqual(browserMiddleIn(TOOL_FILE, 'export const s = z.object({ remind: z.array(z.object({ name: z.string() })) })').map(x => x.place), ['s.remind', 's.remind.name'])
})

test('コメント・頼み文・画面の文・語でない形は「中」の決まりに数えない', () => {
  assert.deepEqual(browserMiddleIn(MIDDLE_FILE, [
    '// 合計は /合計/ で探す',
    "const PROMPT = ['あなたは画面を読む係。', '合計があれば答える。'].join('\\n')",
    "const WORDS = { failed: '読めませんでした。もう一度試してください。' }",
    "const TABS = ['一覧', '詳しく']",
    'const NUMBER = /^\\d+(?:,\\d{3})*$/',
    'const QUOTES = /[「」]/g',
    "const code = '番号'\nconst L = { code: 32 }\nconst CODE = new RegExp(`^[A-Z]{0,${L.code}}$`)",
    "const said = (n: number) => `${n}件を読みました`",
  ].join('\n')), [])
})

test('「中」に数えない物の一覧は、どれも今ある物を指し、理由がある', () => {
  const all = findBrowserMiddle({ all: true })
  const stale = [...notMiddle().keys()].filter(what => (what.includes('#') ? !all.some(x => `${x.file}#${x.place}` === what) : !fs.existsSync(path.join(ROOT, what))))
  assert.deepEqual(stale, [], '一覧から消す（shared/guardrails/browser-middle-not-counted.txt）')
  assert.throws(() => notMiddle('client/shared/browser-x.ts\n'), /理由/)
})
