/**
 * The company a request acts on comes from the server, never from the request (server.md "Company handle",
 * archived in the tag rules-archive-2026-12-17): a company's rows are reached through its handle
 * (`CompanyDataSource.forCompany`), the handle source is given to services only — never to what routes see — and
 * the company id a service opens it with is the checked membership's (`c.var.member.companyId`), a company the
 * service made, a token row, or the companies registry.
 *
 * Three guards, each over everything there is, so a route or a service added later is covered the day it lands:
 *
 * 1. Nothing a route can reach holds the handle source: the `services` object routes import (composition.ts) is
 *    walked object by object and no value in it has `forCompany` (only the per-company repositories listed in
 *    OTHER_FOR_COMPANY, which open one table, not the handle).
 * 2. No route module names the handle source (`companyData`, `forCompany`, `CompanyDataSource`, ports/company-data).
 * 3. No route reads a company id from the request — a URL parameter, query, header or body field whose name says
 *    company, or a whole parameter / query object handed on — except the reads in REQUEST_COMPANY_READS, each with
 *    what checks it before anything is opened; and no request schema anywhere in src takes a company id.
 * (eslint.config.mjs also forbids `c.req.param('companyId')` in routes; this covers the other spellings.)
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'
import { SERVER_SRC, serverSourceFiles } from '../helpers/log-calls'

// lib/auth.ts (imported by the composition root) refuses to load without a secret.
process.env.AUTH_SECRET ??= 'test-secret-for-company-from-server-0123456789'

const ROUTES = join(SERVER_SRC, 'routes')
const routeFiles = readdirSync(ROUTES).filter(f => f.endsWith('.ts')).map(f => join(ROUTES, f))

/** Objects reachable from `root` through own properties (not into functions' closures), each once. */
function reachable(root: unknown): Array<{ path: string; value: object }> {
  const seen = new Set<object>()
  const out: Array<{ path: string; value: object }> = []
  const walk = (v: unknown, path: string) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function') || seen.has(v as object)) return
    seen.add(v as object)
    out.push({ path, value: v as object })
    if (typeof v === 'function') return
    for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
      if ('value' in d) walk(d.value, `${path}.${key}`)
    }
    if (v instanceof Map) for (const [k, x] of v) walk(x, `${path}[${String(k)}]`)
  }
  walk(root, 'services')
  return out
}

/** Repositories reachable from routes that are keyed by company but are not the handle source, with why. */
const OTHER_FOR_COMPANY: Record<string, string> = {}

/** Route reads of a company id from the request, each with what decides before anything of the company is opened. */
const REQUEST_COMPANY_READS: Record<string, string> = {
  "guards.ts: c.req.param('companyId')": 'companyMember and its siblings: the URL only names the company; the membership of the signed-in account is looked up (services.access.memberOf) and the handler gets c.var.member from the server',
  "git-http.ts: c.req.param('company')": 'a private folder\'s repository over git: the session token\'s account must be a member of that company (services.access.memberOf) before anything is read; a non-member gets the same 404 as a missing repository',
  "slack.ts: c.req.param('companyId')": 'a public Slack event: the URL only picks which signing secret checks the exact body; an unsigned request answers an empty 401 and opens nothing',
  'record-ai-auth.ts: c.req.param()': 'the route parameters handed to ai-runs\' routeRefusal, which compares them with the run\'s step; the company is the record token\'s member',
  'agent-events.ts: c.req.query() ×3': 'the AI action log\'s filters (user, kind, dates…); the company is c.var.member\'s',
  'guards.ts: c.req.query()': 'query(schema): parsed by the endpoint\'s zod schema, which names no company (checked below)',
}

const COMPANY_NAME = /compan/i
const REQUEST_READS = new Set(['param', 'query', 'queries', 'header'])

/** `x.req.param('…company…')`, `x.req.param()` (the whole object), `x.var.body.companyId`, `x.req.<anything>.companyId`. */
function requestCompanyReadsIn(file: string, text = readFileSync(file, 'utf8')): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const name = relative(ROUTES, file)
  const isReq = (e: ts.Expression) => ts.isPropertyAccessExpression(e) && e.name.text === 'req'
  const isBody = (e: ts.Expression) => ts.isPropertyAccessExpression(e) && e.name.text === 'body'
    && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'var'
  const rootedInRequest = (e: ts.Expression): boolean => {
    for (let x: ts.Expression = e; ; ) {
      if (isReq(x) || isBody(x)) return true
      if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x) || ts.isParenthesizedExpression(x)) x = x.expression
      else if (ts.isCallExpression(x)) x = x.expression
      else return false
    }
  }
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && isReq(n.expression.expression) && REQUEST_READS.has(n.expression.name.text)) {
      const arg = n.arguments[0]
      // No argument: the whole object handed on. A literal or a constant's name that says company.
      if (!arg || ((ts.isStringLiteralLike(arg) || ts.isIdentifier(arg)) && COMPANY_NAME.test(arg.text))) found.push(`${name}: ${n.getText(sf)}`)
    }
    if (ts.isPropertyAccessExpression(n) && COMPANY_NAME.test(n.name.text) && rootedInRequest(n.expression)) found.push(`${name}: ${n.getText(sf)}`)
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && COMPANY_NAME.test(n.argumentExpression.text) && rootedInRequest(n.expression)) found.push(`${name}: ${n.getText(sf)}`)
    // const { companyId } = c.var.body
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && rootedInRequest(n.initializer)
      && n.name.elements.some(el => COMPANY_NAME.test((el.propertyName ?? el.name).getText(sf)))) found.push(`${name}: ${n.getText(sf)}`)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

/** `key` once, `key ×n` for n > 1: a second copy of a listed read is a new entry. */
function tally(keys: string[]): string[] {
  const n = new Map<string, number>()
  for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1)
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).sort()
}

/** Names a module gives what came from the request as it was (a whole query, body or parameter object). */
const REQUEST_INPUT_NAMES = new Set(['raw', 'query', 'body', 'b', 'params', 'req', 'q', 'payload', 'request'])

/** `raw.companyId`, `body['company_id']`, `{ companyId } = input`: a company read off what the request sent. */
function companyFromInputIn(file: string, text = readFileSync(file, 'utf8')): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const isInput = (e: ts.Expression): boolean => {
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression
    return ts.isIdentifier(e) && REQUEST_INPUT_NAMES.has(e.text)
  }
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n) && COMPANY_NAME.test(n.name.text) && isInput(n.expression)) found.push(`${relative(SERVER_SRC, file)}: ${n.getText(sf)}`)
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && COMPANY_NAME.test(n.argumentExpression.text) && isInput(n.expression)) found.push(`${relative(SERVER_SRC, file)}: ${n.getText(sf)}`)
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && isInput(n.initializer)
      && n.name.elements.some(el => COMPANY_NAME.test((el.propertyName ?? el.name).getText(sf)))) found.push(`${relative(SERVER_SRC, file)}: ${n.getText(sf)}`)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

/** `companyId: z.…` / `company_id: z.…` in an object literal: a request schema that takes a company. */
function companySchemaKeysIn(file: string, text = readFileSync(file, 'utf8')): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAssignment(n) && COMPANY_NAME.test(n.name.getText(sf)) && /^z\b|\bz\./.test(n.initializer.getText(sf))) {
      found.push(`${relative(SERVER_SRC, file)}: ${n.getText(sf).replace(/\s+/g, ' ')}`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

describe('the company comes from the server', () => {
  it('ルートから届くものに会社データの入口 (forCompany) は無い: services を辿っても見つからない', async () => {
    const { services } = await import('../../src/composition')
    const all = reachable(services)
    expect(all.length, 'the walk sees the services (self-test)').toBeGreaterThan(200)
    const holders = all.filter(({ value }) => typeof (value as { forCompany?: unknown }).forCompany === 'function').map(h => h.path).sort()
    expect(holders.filter(p => !(p in OTHER_FOR_COMPANY)), 'routes can reach a company handle source: keep it in composition.ts\'s `shared`, given to services only').toEqual([])
    expect(Object.keys(OTHER_FOR_COMPANY).filter(p => !holders.includes(p)), 'a listed entry is gone: remove it').toEqual([])
  }, 60_000) // importing the composition root builds every service

  it('ルートのコードは会社データの入口を名指ししない', () => {
    expect(routeFiles.length).toBeGreaterThan(30)
    for (const file of routeFiles) {
      const text = readFileSync(file, 'utf8')
      expect(text, `${relative(SERVER_SRC, file)} names the company handle source: call a service with c.var.member instead`)
        .not.toMatch(/\bcompanyData\b|\bforCompany\b|\bCompanyDataSource\b|ports\/company-data/)
    }
  })

  it('ルートは要求に書かれた会社 id を使わない: 読むのは確かめた一覧のものだけ', () => {
    const found = tally(routeFiles.flatMap(f => requestCompanyReadsIn(f)))
    expect(found.filter(k => !(k in REQUEST_COMPANY_READS)), 'a route reads a company from the request: use c.var.member.companyId (companyMember), not the URL, query, header or body').toEqual([])
    expect(Object.keys(REQUEST_COMPANY_READS).filter(k => !found.includes(k)), 'a listed read is gone: remove it').toEqual([])
  })

  it('no request schema in src takes a company id, and no route or service reads one off what the request sent', () => {
    expect(serverSourceFiles().flatMap(f => companySchemaKeysIn(f))).toEqual([])
    const servicesAndRoutes = serverSourceFiles().filter(f => /^(services|routes)\//.test(relative(SERVER_SRC, f)))
    expect(servicesAndRoutes.length).toBeGreaterThan(200)
    expect(servicesAndRoutes.flatMap(f => companyFromInputIn(f)), 'the company is the member\'s (member.companyId), never a field of the query or body').toEqual([])
  })

  it('the composition root never hands out the handle source\'s opener as a value (only calls it)', () => {
    const roots = [join(SERVER_SRC, 'composition.ts'), ...readdirSync(join(SERVER_SRC, 'composition')).map(f => join(SERVER_SRC, 'composition', f))]
    for (const f of roots) {
      expect(readFileSync(f, 'utf8'), `${relative(SERVER_SRC, f)}: forCompany passed on as a value would let its holder open any company`).not.toMatch(/\.forCompany\b(?!\s*\()/)
    }
  })

  it('the scans see what they must refuse (self-test)', () => {
    const reads = (code: string) => requestCompanyReadsIn(join(ROUTES, '__sample__.ts'), code)
    expect(reads("r.get('/', g, c => s.list(c.req.query('companyId')))")).toHaveLength(1)
    expect(reads("r.get('/', g, c => s.list(c.req.header('X-Company')))")).toHaveLength(1)
    expect(reads("r.post('/', g, b, c => s.save(c.var.body.companyId))")).toHaveLength(1)
    expect(reads("r.post('/', g, b, c => s.save(c.var.body!['company_id']))")).toHaveLength(1)
    expect(reads("r.post('/', g, b, c => { const { companyId: id } = c.var.body; return s.save(id) })")).toHaveLength(1)
    expect(reads("r.get('/', g, c => s.list(c.req.param()))")).toHaveLength(1)
    expect(reads("const COMPANY_HEADER = 'x-company'; r.get('/', g, c => s.list(c.req.header(COMPANY_HEADER)))")).toHaveLength(1)
    expect(reads("r.get('/', g, c => s.list(c.var.member, c.req.header(CLIENT_VERSION_HEADER)))")).toEqual([])
    expect(reads("r.get('/:id', g, c => s.get(c.var.member, c.req.param('id'), c.var.member.companyId))")).toEqual([])
    expect(companySchemaKeysIn(join(SERVER_SRC, 'routes/__sample__.ts'), 'const B = z.object({ companyId: z.string() })')).toHaveLength(1)
    const fromInput = (code: string) => companyFromInputIn(join(SERVER_SRC, 'services/__sample__.ts'), code)
    expect(fromInput('events.page(raw.companyId ?? member.companyId)')).toHaveLength(1)
    expect(fromInput("const { companyId } = body")).toHaveLength(1)
    expect(fromInput('const { companyId } = q')).toHaveLength(1)
    expect(fromInput('page((raw as { companyId?: string }).companyId!)')).toHaveLength(1)
    expect(fromInput('events.page(member.companyId, raw.userId)')).toEqual([])
    expect(reachable({ a: { b: [{ forCompany: () => 1 }] } }).some(r => r.path === 'services.a.b.0')).toBe(true)
  })
})
