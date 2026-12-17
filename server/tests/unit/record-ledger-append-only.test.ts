/**
 * A record's history (`record_ledger`) is append-only: a row, once written, is never changed or removed
 * (records.md "Ledger", archived in the tag rules-archive-2026-12-17). Text that may have to be erased lives
 * outside it, in the content store; the ledger holds references.
 *
 * This reads every string and template literal in server/src with the TypeScript compiler and fails on any SQL that
 * would change or remove ledger rows — an UPDATE, a DELETE, a REPLACE (also `INSERT OR REPLACE`), an upsert
 * (`ON CONFLICT … DO UPDATE`), dropping or renaming the table or a column — unless it is in ALLOWED with its reason.
 * The list must match exactly: a new statement fails until it is looked at, and one that left must leave the list.
 * The startup table rebuild (db/schema/table-rebuild.ts, which renames and drops the table it rebuilds) is never
 * pointed at the ledger. Inserting stays with its one writer (tests/unit/record-ledger-delivery.test.ts).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { relative } from 'path'
import ts from 'typescript'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { SERVER_SRC, serverSourceFiles } from '../helpers/log-calls'

/** The table itself, not `record_ledger_seq` (its delivery counter, which is meant to move). */
const T = String.raw`["\`\[]?record_ledger["\`\]]?(?![\w])`
const CHANGES_THE_LEDGER = [
  new RegExp(String.raw`\bUPDATE\s+(?:OR\s+\w+\s+)?${T}`, 'i'),
  new RegExp(String.raw`\bDELETE\s+FROM\s+${T}`, 'i'),
  new RegExp(String.raw`\b(?:REPLACE|INSERT\s+OR\s+REPLACE)\s+INTO\s+${T}`, 'i'),
  new RegExp(String.raw`\bINTO\s+${T}[\s\S]*\bON\s+CONFLICT\b[\s\S]*\bDO\s+UPDATE\b`, 'i'),
  new RegExp(String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?${T}`, 'i'),
  new RegExp(String.raw`\bALTER\s+TABLE\s+${T}\s+(?!ADD\s+COLUMN\b)`, 'i'),
]

/**
 * Statements that change ledger rows today, each with why it does not rewrite history. Key: `file: statement`
 * (whitespace collapsed).
 */
const ALLOWED: Record<string, string> = {
  'adapters/sqlite/record-contents.ts: UPDATE record_ledger SET note = ?, changes = ?, decision = ? WHERE company_id = ? AND record_id = ? AND version = ?':
    'migrateCompanyContents, once per company at startup (record_settings.content_store): a row written before the content store gets a reference to its own text in place of the text — the same words read back, nothing else changes (records.md "The content store")',
}

/** Every string and template literal of a source text (a template's `${…}` kept as written). */
function literalsOf(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text)
    else if (ts.isTemplateExpression(n)) out.push(n.getText(sf).slice(1, -1))
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** `key` once, `key ×n` for n > 1: a second copy of an allowed statement is a new entry. */
function tally(keys: string[]): string[] {
  const n = new Map<string, number>()
  for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1)
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).sort()
}

function ledgerChangesIn(file: string, text: string): string[] {
  return literalsOf(file, text)
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(s => CHANGES_THE_LEDGER.some(re => re.test(s)))
    .map(s => `${file}: ${s}`)
}

describe('the record ledger is append-only', () => {
  const files = serverSourceFiles()

  it('記録の経緯 (record_ledger) は書き足すだけ: 行を変える・消す SQL は確かめた一覧のものだけ', () => {
    expect(files.length).toBeGreaterThan(300)
    const found = tally(files.flatMap(f => ledgerChangesIn(relative(SERVER_SRC, f), readFileSync(f, 'utf8'))))
    expect(found.filter(k => !(k in ALLOWED)), 'this changes or removes rows of the record history: append a new entry instead (an undo is an entry too)').toEqual([])
    expect(Object.keys(ALLOWED).filter(k => !found.includes(k)), 'a listed statement is gone or changed: remove it from ALLOWED').toEqual([])
  })

  it('the startup table rebuild (rename, copy, drop) is never pointed at record_ledger', () => {
    const callers = files.filter(f => /\brebuildTableFor\(/.test(readFileSync(f, 'utf8')) && !f.endsWith('table-rebuild.ts'))
    expect(callers.length, 'the check sees the rebuilds (self-test)').toBeGreaterThan(0)
    for (const f of callers) {
      expect(literalsOf(f, readFileSync(f, 'utf8')).filter(s => /^record_ledger$/.test(s) || /CREATE TABLE (?:IF NOT EXISTS )?record_ledger\b(?!_)/.test(s)),
        `${relative(SERVER_SRC, f)} rebuilds record_ledger`).toEqual([])
    }
  })

  it('the schema as a server builds it: an entry of the same record and version is refused, never replaces the one there; no trigger changes the ledger', () => {
    const conn = new Database(':memory:')
    initDatabase(conn)
    const at = '2026-12-17T00:00:00.000Z'
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u', at, at)
    const insert = (action: string) => conn.prepare(`INSERT INTO record_ledger (company_id, record_id, version, action, actor_id, actor_kind, at)
      VALUES ('a', 'task-1', 1, ?, 'u', 'human', ?)`).run(action, at)
    insert('create')
    expect(() => insert('complete')).toThrow(/UNIQUE|PRIMARY/)
    expect(conn.prepare("SELECT action FROM record_ledger WHERE company_id = 'a'").all()).toEqual([{ action: 'create' }])
    const triggers = conn.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>
    expect(triggers.length, 'the check sees the triggers (self-test)').toBeGreaterThan(0)
    expect(triggers.filter(t => CHANGES_THE_LEDGER.some(re => re.test(t.sql.replace(/\s+/g, ' ')))).map(t => t.name)).toEqual([])
    conn.close()
  })

  it('finds every spelling (self-test)', () => {
    const hits = (sql: string) => ledgerChangesIn('x.ts', `conn.prepare(\`${sql}\`)`).length
    expect(hits('UPDATE record_ledger SET note = ? WHERE company_id = ?')).toBe(1)
    expect(hits('update  "record_ledger"\n set x = 1')).toBe(1)
    expect(hits('UPDATE OR IGNORE record_ledger SET x = 1')).toBe(1)
    expect(hits('DELETE FROM record_ledger WHERE company_id = ?')).toBe(1)
    expect(hits('INSERT OR REPLACE INTO record_ledger (a) VALUES (?)')).toBe(1)
    expect(hits('REPLACE INTO record_ledger (a) VALUES (?)')).toBe(1)
    expect(hits('INSERT INTO record_ledger (a) VALUES (?) ON CONFLICT (a) DO UPDATE SET b = 1')).toBe(1)
    expect(hits('DROP TABLE IF EXISTS record_ledger')).toBe(1)
    expect(hits('ALTER TABLE record_ledger RENAME TO x')).toBe(1)
    expect(hits('ALTER TABLE record_ledger DROP COLUMN note')).toBe(1)
    expect(hits('CREATE TRIGGER t AFTER INSERT ON records BEGIN DELETE FROM record_ledger WHERE record_id = NEW.id; END')).toBe(1)
    // Not the ledger's rows: adding a column, its counter, reading, inserting.
    expect(hits('ALTER TABLE record_ledger ADD COLUMN via TEXT')).toBe(0)
    expect(hits('UPDATE record_ledger_seq SET next_seq = next_seq + 1 WHERE company_id = ?')).toBe(0)
    expect(hits('SELECT * FROM record_ledger WHERE company_id = ?')).toBe(0)
    expect(hits('INSERT INTO record_ledger (a) VALUES (?)')).toBe(0)
  })
})
