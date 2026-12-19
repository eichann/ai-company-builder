/**
 * Unit Test: error lines (lib/error-log.ts) never print an error's text.
 *
 * A git error's message is its command line plus stderr — file paths, a
 * private folder's name, the push checker's rejections. The shared log gets
 * the caller's fixed sentence, the error's kind (name, code, exit code) and
 * the stack's code locations only.
 */
import path from 'path'
import ts from 'typescript'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { errorKind, logAmount, logCode, logError, logId, logInfo, logLine, logRoute, logWarn } from '../../src/lib/error-log'

const SECRET = '人事評価_極秘'

function gitError(): Error {
  // The shape lib/git-exec.ts throws, with a multi-line stderr that even looks like a stack frame.
  const stderr = `fatal: path '営業部/${SECRET}/査定.md' does not exist\n    at ${SECRET}/給与.md`
  return Object.assign(new Error(`Command failed: git show main:営業部/${SECRET}/査定.md (exit 128)\n${stderr}`), { code: 128, signal: null, stderr })
}

afterEach(() => { vi.restoreAllMocks() })

describe('logError', () => {
  it('prints the fixed sentence, the kind and code locations — not the message, stderr or a path', () => {
    const lines: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })

    logError('company-files', 'failed to read company files', gitError())
    const fsError = Object.assign(new Error(`ENOENT: no such file or directory, open '/data/repos/x/${SECRET}'`), { code: 'ENOENT' })
    logError('departments', 'failed to create a department', fsError)

    const out = lines.join('\n')
    expect(out).not.toContain(SECRET)
    expect(out).not.toContain('営業部')
    expect(out).not.toContain('Command failed')
    expect(out).toMatch(/^\[company-files\] failed to read company files: Error exit=128$/m)
    expect(out).toMatch(/^\[departments\] failed to create a department: Error code=ENOENT$/m)
    expect(out).toMatch(/^ {4}at .*error-log\.test\.ts/m) // where it happened stays findable
  })

  it('a code that is not id-shaped is left out', () => {
    expect(errorKind(Object.assign(new Error('x'), { code: `bad ${SECRET}` }))).toBe('Error')
    expect(errorKind('a string with a path 営業部/x')).toBe('non-Error string')
  })
})

/** The line numbers (1-based) of `lines` that do not compile against lib/error-log.ts. */
function typeErrorLines(lines: string[]): number[] {
  const logger = path.resolve(__dirname, '../../src/lib/error-log.ts')
  const snippet = path.join(path.dirname(logger), '__log_safe_type_probe__.ts')
  const options = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, skipLibCheck: true, types: ['node'] }
  const host = ts.createCompilerHost(options)
  const read = host.readFile.bind(host)
  host.readFile = f => (path.resolve(f) === snippet ? lines.join('\n') : read(f))
  const exists = host.fileExists.bind(host)
  host.fileExists = f => path.resolve(f) === snippet || exists(f)
  const program = ts.createProgram([snippet], options, host)
  const source = program.getSourceFile(snippet)!
  return [...new Set(ts.getPreEmitDiagnostics(program, source).map(d => source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1))].sort((a, b) => a - b)
}

describe('ログに書けるのは決まった文と確かめた値だけ（#1278）', () => {
  it('型で止める: 実行時に組み立てた文、ただの文字列の値は書けない — 決まった文と、id・コード・数・真偽だけが通る', () => {
    expect(typeErrorLines([
      `import { logError, logInfo, logWarn, logId, logCode, logAmount } from './error-log'`, // 1
      `declare const folder: string`, // 2
      `declare const companyId: string`, // 3
      `logError('x', 'reading failed', new Error(), { company: logId(companyId), count: 2, done: true, why: logCode('stale'), took: logAmount(1, 'ms') })`, // 4
      `logInfo('x', 'a fixed sentence')`, // 5
      `logWarn('x', \`failed for \${folder}\`)`, // 6: a sentence built at run time
      `logError('x', folder)`, // 7: a sentence from a variable
      `logInfo('x', 'reading failed', { folder })`, // 8: a plain string as a value
      `logWarn(folder, 'a fixed sentence')`, // 9: a tag from a variable
      `logInfo('x', 'reading failed', { company: companyId })`, // 10: an id not checked
      `const fixed = 'one of the code\\'s sentences'`, // 11
      `logInfo('x', fixed)`, // 12: a constant is a literal
      `logWarn('x', \`failed for \${folder}\` as const)`, // 13: a template with a hole, even \`as const\`
      `logInfo('x', 'reading failed', { [folder]: 1 })`, // 14: a key from data
      `logInfo('x', Math.random() > 0.5 ? 'reading' : \`failed for \${folder}\` as const)`, // 15: one member with a hole
    ])).toEqual([6, 7, 8, 9, 10, 13, 14, 15])
  })

  it('値を作る関数は形を確かめる: 空白・スラッシュ・日本語の入った文字列は id にもコードにもならない', () => {
    expect(logId('3f1c2a9e-0b6d-4d1e-9a51-6f0e2b7c8d90')).toBe('3f1c2a9e-0b6d-4d1e-9a51-6f0e2b7c8d90')
    expect(logId('2026-12-18T10:00:00.000Z')).toBe('2026-12-18T10:00:00.000Z')
    for (const free of [`営業部/${SECRET}`, 'two words', '/data/repos/x.git', '', 'a'.repeat(101)]) expect(logId(free), free).toBe('(not-an-id)')
    expect(logCode('not-found')).toBe('not-found')
    for (const free of ['見積もり', 'stale reason', '1abc', 'x/y']) expect(logCode(free), free).toBe('(not-a-code)')
    expect(logAmount(12.345, 'ms', 2)).toBe('12.35ms')
    expect(logRoute('/api/companies/:companyId/files')).toBe('/api/companies/:companyId/files')
    expect(logRoute(`/api/x/${SECRET}`)).toBe('(no route)')
  })

  it('info / warn の行: [tag] 決まった文 key=値 — 名前の形でないキーは出さない', () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
    logInfo('jobs', 'ran', { ran: 3, company: logId('co-1'), skipped: null })
    logWarn('jobs', 'a key that is text is left out', { [SECRET]: 1, ok: true })
    expect(lines).toEqual(['[jobs] ran ran=3 company=co-1', '[jobs] a key that is text is left out ok=true'])
  })

  it('型をすり抜けた値 (any) も、書く前にもう一度形を見る: 空白や日本語の入った文字列は (unchecked) になる', () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const slipped = JSON.parse(JSON.stringify({ folder: `営業部/${SECRET}`, note: 'two words' })) as any
    logInfo('jobs', 'ran', slipped)
    logLine('jobs', JSON.parse(JSON.stringify([['two words'], `営業部/${SECRET}`, 3])))
    expect(lines).toEqual(['[jobs] ran folder=(unchecked) note=(unchecked)', '[jobs] (unchecked) (unchecked) 3'])
  })

  it('スタックはコードの場所の行だけ: メッセージの中の「    at …」は出さない', () => {
    const lines: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
    // A message whose lines look like frames: only real code locations after it are printed.
    const err = new Error(`first\n    at ${SECRET} (/data/${SECRET}.md:13:4)`)
    err.stack = `Error: ${err.message}\n    at ${SECRET}.txt\n    at readThing (/app/src/services/x.ts:10:5)\n    at /app/src/y.ts:3:1`
    logError('x', 'failed', err)
    // The stack kept from another message cannot be told apart from it: no frame at all.
    const other = new Error('second')
    other.stack = `Error: other\n    at ${SECRET} (/data/${SECRET}.md:13:4)\n    at readThing (/app/src/services/x.ts:10:5)`
    logError('x', 'failed again', other)
    const out = lines.join('\n')
    expect(out).not.toContain(SECRET)
    expect(lines[0]).toContain('    at readThing (/app/src/services/x.ts:10:5)')
    expect(lines[0]).toContain('    at /app/src/y.ts:3:1')
    expect(lines[1]).toBe('[x] failed again: Error')
  })
})
