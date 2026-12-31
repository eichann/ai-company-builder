/**
 * Rules that answer a similar question in more than one place, pinned side by side with today's answers: a change to one
 * of them shows here, next to what the others say. A row that changes on purpose changes in the same commit.
 */
import { describe, expect, it } from 'vitest'
import { SECRET_PATTERNS, secretIn } from '../../../shared/core/secret-patterns'
import { isExternalAddress } from '../../../shared/core/mail'
import { isInternalSender } from '../../../shared/core/intake-settings'
import { driveAudience, driveFolderReachesOutside } from '../../../shared/core/google-drive'
import { checkValue } from '../../../shared/core/record-values'
import { acbToExternal, externalToAcb } from '../../../shared/core/plugin-values'
import type { PluginMapping } from '../../../shared/core/plugin-mapping'
import { canReadGate, canReadPrivateScope, isHiddenFrom, resolveAccess, scopesKnownTo, type ScopeWithRules } from '../../../shared/core/permissions'
import { isPersonalPath } from '../../../shared/core/records'
import { isPersonalFolderPath } from '../../../shared/core/local-folders'
import { jobPathProblem, departmentSkillPath } from '../../../shared/core/jobs'
import { browserSkillPathOf } from '../../../shared/core/browser-skill'
import { skillShareDestination } from '../../../shared/core/approvals'
import { shelfPlacePath } from '../../../shared/core/skill-shelf'
import { personalPaths, utf8Bytes } from '../../src/lib/push-check/rules'

describe('the kinds of key the shared list names', () => {
  // Joined from parts: this file never looks like it holds a key.
  const tail = (n: number) => 'Ab3dEfGh1jKLm5nOpQ7rStUv'.repeat(Math.ceil(n / 24)).slice(0, n)
  const samples: Record<string, string> = {
    'AWS Access Key ID': ['AK', 'IA', tail(16).toUpperCase()].join(''),
    'Private Key': ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
    'GitHub Personal Access Token': ['gh', 'p_', tail(36)].join(''),
    'GitHub OAuth Token': ['gh', 'o_', tail(36)].join(''),
    'GitHub Fine-grained PAT': ['github', '_pat_', tail(22)].join(''),
    'OpenAI/Anthropic API Key': ['s', 'k-', tail(20)].join(''),
    'Slack Token': ['xo', 'xb-', tail(10)].join(''),
    'Google API Key': ['AI', 'za', tail(35)].join(''),
  }

  it('each kind has a sample found under its name', () => {
    expect(SECRET_PATTERNS.map(p => p.name)).toEqual(Object.keys(samples))
    for (const [name, sample] of Object.entries(samples)) expect(secretIn(sample), name).toBe(name)
  })
})

describe('is this address inside the company (company domain: example.com)', () => {
  const inside = ['example.com']
  const person = (address: string) => [{ type: 'user', emailAddress: address }]
  it.each([
    // address,               mail card, inbox,  Drive folder, Drive card
    ['a@example.com',          true,     true,   true,         true],
    ['a@EXAMPLE.com',          true,     true,   true,         true],
    ['a@sales.example.com',    true,     false,  false,        false],
    ['a@notexample.com',       false,    false,  false,        false],
    ['a@example.net',          false,    false,  false,        false],
  ])('%s', (address, mail, intake, driveFolder, driveCard) => {
    expect(!isExternalAddress(address, inside)).toBe(mail)
    expect(isInternalSender({ address }, inside)).toBe(intake)
    expect(!driveFolderReachesOutside(person(address), 'example.com')).toBe(driveFolder)
    expect(driveAudience(person(address), 'example.com', null).outsideDomains.length === 0).toBe(driveCard)
  })
})

describe('what a date becomes on each side', () => {
  const pkg = {
    manifest: { objects: { deal: { recordType: 'deal' } } },
    types: { deal: { fields: { due: { kind: 'date', source: 'server' } } } },
  } as unknown as Parameters<typeof externalToAcb>[0]
  const mapping = { objects: { deal: { fields: { due: { from: 'due_at', write: true } } } }, people: {} } as unknown as PluginMapping
  const read = (raw: string) => externalToAcb(pkg, mapping, 'deal', { due_at: raw }).values.due
  const typed = (v: string) => typeof checkValue({ kind: 'date' }, v, () => true) === 'string'
  const written = (v: string) => acbToExternal(pkg, mapping, 'deal', { due: v }).ok

  it.each([
    // value,                   read from outside, accepted in a field, written outside
    ['2026-12-20',              '2026-12-20',      true,                true],
    ['2026-12-20T15:00',        '2026-12-20',      true,                false],
    ['2026-12-31T15:30:00Z',    '2026-12-31',      false,               false],
    ['1767225600000',           '2026-01-01',      false,               false],
    ['1767225600',              '1970-01-21',      false,               false],
    ['2026-02-31',              '2026-02-31',      false,               true],
  ])('%s', (value, fromOutside, accepted, toOutside) => {
    expect(read(value)).toBe(fromOutside)
    expect(typed(value)).toBe(accepted)
    expect(written(value)).toBe(toOutside)
  })
})

describe('may this person read a private folder (Sales/secret, opened to one member)', () => {
  const rule = (subjectType: 'everyone' | 'user', subjectId: string) => ({ id: subjectId, subjectType, subjectId, canRead: true, canWrite: true })
  const company = { id: 'c', path: '', kind: 'company', repoId: null, rules: [rule('everyone', '')] }
  const secret = { id: 's', path: 'Sales/secret', kind: 'folder', repoId: 'r', rules: [rule('user', 'listed')] }
  const scopes = [company, secret] as unknown as ScopeWithRules[]
  const repo = (role: string) => ({ getMemberRole: () => role as 'member', listScopes: () => scopes })

  it.each([
    ['listed', 'member', true],
    ['other', 'member', false],
    ['boss', 'owner', true],
    ['boss', 'admin', true],
  ])('%s (%s): every function says the same', (userId, role, may) => {
    const gate = scopes[1]
    expect(resolveAccess('c', userId, 'Sales/secret', repo(role)).read).toBe(may)
    expect(resolveAccess('c', userId, 'Sales/secret/plan.md', repo(role)).read).toBe(may)
    expect(canReadGate(gate, userId, role)).toBe(may)
    expect(canReadPrivateScope(gate, userId, role)).toBe(may)
    expect(isHiddenFrom(scopes, 'Sales/secret/plan.md', userId, role)).toBe(!may)
    expect(scopesKnownTo(scopes, userId, role).includes(gate)).toBe(may)
  })
})

describe('is this path in a member’s own .personal folder', () => {
  it.each([
    // path,                          record links, shared folders, job paths, push check
    ['.personal/memo.md',             true,         true,           true,      true],
    ['Sales/.personal/memo.md',       true,         true,           true,      true],
    ['Sales/.Personal/memo.md',       true,         true,           true,      true],
    ['Sales/.personal',               false,        true,           true,      true],
    ['Sales/.personal/.gitignore',    true,         false,          true,      false],
    ['Sales/personal/memo.md',        false,        false,          false,     false],
    ['Sales/a.personal/memo.md',      false,        false,          false,     false],
  ])('%s', (path, link, folder, job, push) => {
    expect(isPersonalPath(path)).toBe(link)
    expect(isPersonalFolderPath(path)).toBe(folder)
    expect(jobPathProblem(path) !== null).toBe(job)
    // The push checker reads git's bytes.
    expect(personalPaths([utf8Bytes(path)]).length > 0).toBe(push)
  })
})

describe('where a Skill lives', () => {
  it.each([[null, '.claude/skills/order-copy'], ['営業', '営業/.claude/skills/order-copy']])('place %s', (place, path) => {
    expect(browserSkillPathOf(place, 'order-copy')).toBe(path)
    expect(skillShareDestination({ place, name: 'order-copy' })).toBe(path)
    expect(shelfPlacePath('skill', place, 'order-copy', 'SKILL.md')).toBe(`${path}/SKILL.md`)
    if (place !== null) expect(departmentSkillPath({ place, skill: 'order-copy' })).toBe(path)
  })
})
