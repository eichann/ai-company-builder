import { describe, expect, it } from 'vitest'

import { ApiError, type PermissionRule } from '@/lib/api'
import { describeRules, draftFromRules, losingEdit, previewAccess, rulesFromDraft, sameDraft } from '@/lib/edit-access'
import { describeError } from '@/lib/errors'
import { DEPARTMENT_ADD_HELD_BACK_WORDS } from '../../shared/core/task-settings'
import { isValidFolderName, suggestFolderName } from '@/lib/folder-name'
import { compareBuilds, formatBuild, formatRelative, latest, parseBuild, parseServerDate } from '@/lib/format'
import { isManualPath, manualSiteOf, safeRedirect } from '@/lib/redirect'
import { explainRejection } from '@/lib/rejections'
import { members } from './fixtures'
// The server's parser and order (server/src/lib/client-version.ts re-exports
// these; the admin image has no server/ to import from).
import { compareClientVersions, parseClientVersion } from '../../shared/core/client-version'

describe('dates', () => {
  it('reads SQLite datetime() values as UTC', () => {
    expect(parseServerDate('2026-10-21 03:00:00')?.toISOString()).toBe('2026-10-21T03:00:00.000Z')
    expect(parseServerDate('2026-10-21T03:00:00.000Z')?.toISOString()).toBe('2026-10-21T03:00:00.000Z')
    expect(parseServerDate(null)).toBeNull()
    expect(parseServerDate('garbage')).toBeNull()
  })

  it('formats relative times in Japanese', () => {
    const now = new Date('2026-10-21T12:00:00Z')
    expect(formatRelative('2026-10-21T11:59:30Z', now)).toBe('たった今')
    expect(formatRelative('2026-10-21T11:55:00Z', now)).toBe('5分前')
    expect(formatRelative('2026-10-21T09:00:00Z', now)).toBe('3時間前')
    expect(formatRelative('2026-10-19T12:00:00Z', now)).toBe('2日前')
    expect(formatRelative(null, now)).toBe('—')
  })

  it('picks the latest timestamp', () => {
    expect(latest(null, '2026-10-20T00:00:00Z', '2026-10-21 00:00:00')).toBe('2026-10-21 00:00:00')
    expect(latest(null, undefined)).toBeNull()
  })
})

describe('client builds', () => {
  it('shows a friendly version', () => {
    expect(formatBuild({ semver: '0.0.1', sha: 'abc', commitDate: '20261021031200', dev: false })).toBe('0.0.1（2026/10/21 版）')
    expect(formatBuild({ semver: '0.0.1-dev', sha: 'abc', commitDate: '20261021031200', dev: true })).toBe('開発版 0.0.1（2026/10/21 版）')
    expect(formatBuild(null)).toBe('—')
    expect(formatBuild(null, 'weird')).toBe('weird')
  })

  // The members page marks "outdated" with compareBuilds over the parsed
  // builds the API sends; the server's gates rank the raw versions. Same order.
  it('ranks the builds the API sends exactly as the server ranks the raw versions', () => {
    const raws = [
      '0.0.1+95346af.20261021031200', '0.0.1+95346af.20261022000000', '0.0.1-dev+95346af.20261231000000',
      '0.0.1-dev.2+aaaaaaa.20261021031200', '0.0.1-alpha+aaaaaaa.20261021031200', '0.0.1-1+aaaaaaa.20261021031200',
      '0.0.1+nogit.00000000000000', '0.0.2+bbbbbbb.20250101000000', '0.1.0', '1.0.0-rc.1+ccccccc.20261021031200',
      '0.0.10+ddddddd.20240101000000',
    ]
    for (const a of raws) {
      for (const b of raws) {
        const server = Math.sign(compareClientVersions(parseClientVersion(a)!, parseClientVersion(b)!))
        expect(Math.sign(compareBuilds(parseBuild(a)!, parseBuild(b)!)), `${a} vs ${b}`).toBe(server)
      }
    }
    expect(parseBuild('not a version')).toBeNull()
  })
})

describe('push rejections', () => {
  it('explains known markers in plain Japanese', () => {
    expect(explainRejection('PROTECTED_CONFIG')?.title).toBe('管理者だけが変更できる設定ファイルが含まれていた')
    expect(explainRejection('PERSONAL_PATH')?.title).toBe('個人用フォルダ(.personal)のファイルが含まれていた')
    expect(explainRejection('[SECRET_DETECTED]')?.title).toMatch(/秘密情報/)
    expect(explainRejection('WINPATH_DETECTED')?.title).toMatch(/Windows/)
  })

  it('returns null for unknown markers so the raw marker is shown', () => {
    expect(explainRejection('SOMETHING_NEW')).toBeNull()
  })
})

describe('errors', () => {
  it('turns API failures into next steps', () => {
    expect(describeError(new ApiError(403, 'Only owners'))).toMatch(/権限がありません/)
    expect(describeError(new ApiError(409, 'A folder with this name already exists'))).toMatch(/別のフォルダ名/)
    expect(describeError(new ApiError(500, 'boom'))).toMatch(/少し待って/)
    expect(describeError(new TypeError('Failed to fetch'))).toMatch(/サーバーに接続できません/)
  })

  it('says why a department manager may not put someone in a department, in the server\'s words, for each reason', () => {
    for (const code of ['READERS_OWNER_ONLY', 'KEY_USERS_OWNER_ONLY'] as const) {
      const message = DEPARTMENT_ADD_HELD_BACK_WORDS[code]
      expect(describeError(new ApiError(403, message, { error: message, code })), code).toBe(message)
    }
  })

  it('says a change from a page the server does not trust in the server\'s words (where to open the console), not as missing rights', () => {
    const message = 'このページの住所からの操作は受け付けていません。サーバーに登録した住所（PUBLIC_URL）で管理画面を開き直してください。'
    expect(describeError(new ApiError(403, message, { error: message, code: 'CROSS_SITE_REFUSED' }))).toBe(message)
  })

  it('shows a failed company creation in the server\'s own words: nothing was kept, try again', () => {
    const message = '会社を作成できませんでした。途中までの内容は残していません。少し待ってから、もう一度お試しください。'
    const err = new ApiError(503, message, { error: message, code: 'COMPANY_CREATION_FAILED' })
    expect(describeError(err)).toBe(message)
  })
})

describe('redirects', () => {
  it('only allows same-origin paths', () => {
    expect(safeRedirect('/invite/abc')).toBe('/invite/abc')
    expect(safeRedirect('//evil.example')).toBe('/dashboard')
    expect(safeRedirect('https://evil.example')).toBe('/dashboard')
    expect(safeRedirect('/\\evil.example')).toBe('/dashboard')
    expect(safeRedirect(null)).toBe('/dashboard')
  })

  // Each would leave this console after sign-in once the URL parser strips a tab / newline or reads
  // `\` as `/` (`/<TAB>/evil.example` → `//evil.example`), or is not a path at all.
  it.each([
    ['tab', '/\t/evil.example'],
    ['newline', '/\n/evil.example'],
    ['carriage return', '/\r/evil.example'],
    ['tab inside', '/a/../\t/evil.example'],
    ['NUL', '/\u0000/evil.example'],
    ['DEL', '/\u007f/evil.example'],
    ['line separator', '/\u2028/evil.example'],
    ['paragraph separator', '/\u2029/evil.example'],
    ['encoded tab', '/%09/evil.example'],
    ['encoded newline', '/%0a/evil.example'],
    ['encoded CR', '/%0D/evil.example'],
    ['encoded backslash', '/%5cevil.example'],
    ['encoded slash', '/%2F/evil.example'],
    ['backslash', '\\evil.example'],
    ['slash backslash', '/\\evil.example'],
    ['slash two backslashes', '/\\\\evil.example'],
    ['backslash later', '/dashboard\\..\\..\\evil'],
    ['protocol-relative', '//evil.example'],
    ['https', 'https://evil.example'],
    ['javascript', 'javascript:alert(1)'],
    ['leading space', ' /dashboard'],
    ['leading space before //', ' //evil.example'],
    ['dot segments to //', '/x/..//evil.example'],
    ['manual dot segments to tab', '/manual/../%09/evil.example'],
    ['manual dot segments to //', '/manual/..//evil.example'],
    ['malformed escape', '/%E0%A4%A'],
    ['empty', ''],
  ])('refuses %s', (_name, value) => {
    expect(safeRedirect(value)).toBe('/dashboard')
  })

  it('keeps ordinary paths with their query and hash, normalised', () => {
    expect(safeRedirect('/companies/c1/members?tab=all#top')).toBe('/companies/c1/members?tab=all#top')
    expect(safeRedirect('/invite/abc?x=1')).toBe('/invite/abc?x=1')
    expect(safeRedirect('/companies/c1/../c2')).toBe('/companies/c2')
  })

  it('keeps a manual page, and judges isManualPath on the normalised path', () => {
    expect(safeRedirect('/manual/guide.html')).toBe('/manual/guide.html')
    expect(safeRedirect('/manual/guide.html#sync')).toBe('/manual/guide.html#sync')
    expect(isManualPath(safeRedirect('/manual/guide.html'))).toBe(true)
    expect(isManualPath(safeRedirect('/manual/../dashboard'))).toBe(false)
    expect(isManualPath(safeRedirect('/manual/%2e%2e/companies'))).toBe(false)
  })

  it('tells the administrator guide from the manual, only on the normalised path (server.md "The administrator guide")', () => {
    expect(manualSiteOf(safeRedirect('/manual-admin/03-busho.html'))).toBe('manual-admin')
    expect(manualSiteOf(safeRedirect('/manual/guide.html'))).toBe('manual')
    expect(manualSiteOf(safeRedirect('/manual-admin/../dashboard'))).toBe(null)
    expect(manualSiteOf(safeRedirect('/manual-admin/%2e%2e/companies'))).toBe(null)
    expect(manualSiteOf(safeRedirect('/manual-admin//evil.example'))).toBe('manual-admin') // same origin, a path under the guide
    expect(manualSiteOf(safeRedirect('//evil.example/manual-admin/x.html'))).toBe(null)
    expect(manualSiteOf(safeRedirect('/manual-adminx/x.html'))).toBe(null)
    expect(manualSiteOf('/manual-admin')).toBe(null)
    // The phone page (server/src/routes/phone.ts) is opened as a whole page after sign-in too; nothing else under /m….
    expect(manualSiteOf(safeRedirect('/m/'))).toBe('phone')
    expect(manualSiteOf(safeRedirect('/mx/'))).toBe(null)
    expect(manualSiteOf(safeRedirect('/m/../dashboard'))).toBe(null)
  })
})

// isValidFolderName itself is compared with the server's and the app's copies
// in client/tests/rule-parity-names.test.ts.
describe('folder names', () => {
  it('suggests a valid folder from a name', () => {
    expect(suggestFolderName('営業 企画部')).toBe('営業-企画部')
    expect(suggestFolderName('  Sales & Marketing ')).toBe('Sales-Marketing')
    expect(isValidFolderName(suggestFolderName('#マーケ'))).toBe(true)
  })
})

describe('per-place edit choice', () => {
  const rule = (subjectType: PermissionRule['subjectType'], subjectId: string | null, canWrite: boolean): PermissionRule => ({
    id: `${subjectType}:${subjectId}`,
    subjectType,
    subjectId,
    subjectLabel: subjectId ?? '全員',
    canRead: true,
    canWrite,
  })
  const tanaka = { subjectType: 'user', subjectId: 'u_member' } as const
  const roleMember = { subjectType: 'role', subjectId: 'member' } as const

  it('reads the three choices from rules', () => {
    expect(draftFromRules([])).toEqual({ draft: { mode: 'inherit', editors: [] }, custom: false })
    expect(draftFromRules([rule('everyone', null, true)])).toEqual({ draft: { mode: 'everyone', editors: [] }, custom: false })
    expect(draftFromRules([rule('everyone', null, false), rule('user', 'u_member', true), rule('role', 'member', true)])).toEqual({
      draft: { mode: 'specific', editors: [tanaka, roleMember] },
      custom: false,
    })
    // A redundant read-only rule under 指定した人だけ changes nothing.
    expect(draftFromRules([rule('everyone', null, false), rule('user', 'u_member', false)]).custom).toBe(false)
  })

  it('flags rules the choice cannot express', () => {
    expect(draftFromRules([rule('everyone', null, true), rule('user', 'u_member', false)]).custom).toBe(true)
    expect(draftFromRules([rule('everyone', null, false), rule('role', 'member', true), rule('user', 'u_member', false)]).custom).toBe(true)
    expect(draftFromRules([rule('user', 'u_member', true)]).custom).toBe(true)
  })

  it('writes a complete rule set for each choice', () => {
    expect(rulesFromDraft({ mode: 'inherit', editors: [tanaka] })).toEqual([])
    expect(rulesFromDraft({ mode: 'everyone', editors: [tanaka] })).toEqual([{ subjectType: 'everyone', subjectId: null, canWrite: true }])
    expect(rulesFromDraft({ mode: 'specific', editors: [tanaka] })).toEqual([
      { subjectType: 'everyone', subjectId: null, canWrite: false },
      { subjectType: 'user', subjectId: 'u_member', canWrite: true },
    ])
    expect(sameDraft({ mode: 'specific', editors: [tanaka, roleMember] }, { mode: 'specific', editors: [roleMember, tanaka] })).toBe(true)
    expect(sameDraft({ mode: 'everyone', editors: [tanaka] }, { mode: 'everyone', editors: [] })).toBe(true)
  })

  it('the preview decides edit by the server rule (owner/admin always, user rule beats role) and finds who loses edit', () => {
    const open = previewAccess(members, [rule('everyone', null, true)], '')
    const only = previewAccess(members, rulesFromDraft({ mode: 'specific', editors: [] }), '営業部')
    expect(only.find((m) => m.userId === 'u_owner')).toMatchObject({ write: true, reason: 'role' })
    expect(only.find((m) => m.userId === 'u_member')).toMatchObject({ read: true, write: false, decidedBy: { path: '営業部', subjectLabel: '全員' } })
    expect(losingEdit(open, only).map((m) => m.userId)).toEqual(['u_member'])
    const userBeatsRole = previewAccess(members, [rule('everyone', null, false), rule('role', 'member', true), rule('user', 'u_member', false)], '')
    expect(userBeatsRole.find((m) => m.userId === 'u_member')?.write).toBe(false)
    // A rule the server stored as "no read" (a private folder's everyone rule)
    // previews as no access, as GET /permissions/effective reports it.
    const others = [...members, { ...members[2], id: 'm4', userId: 'u_other', email: 'other@example.com', name: '山田 次郎' }]
    const closed = previewAccess(others, [{ ...rule('everyone', null, false), canRead: false }, rule('user', 'u_member', true)], '秘密')
    expect(closed.find((m) => m.userId === 'u_member')).toMatchObject({ read: true, write: true })
    expect(closed.find((m) => m.userId === 'u_other')).toMatchObject({ read: false, write: false, reason: 'no-rule' })
  })

  it('a new department\'s rules (everyone reads, the people who belong edit) round-trip and preview by who belongs', () => {
    // As the server sends them for a department created now.
    const sales = { ...rule('department', 'd_sales', true), subjectLabel: '営業部に所属する人', memberIds: ['u_member'] }
    const saved = [rule('everyone', null, false), sales]
    const { draft, custom } = draftFromRules(saved)
    // Saving the editor unchanged keeps the department rule, never a fixed list of people.
    expect(custom).toBe(false)
    expect(rulesFromDraft(draft)).toEqual([
      { subjectType: 'everyone', subjectId: null, canWrite: false },
      { subjectType: 'department', subjectId: 'd_sales', canWrite: true },
    ])
    expect(describeRules(saved, members)).toBe('指定した人だけ（営業部に所属する人）')
    const others = [...members, { ...members[2], id: 'm4', userId: 'u_other', email: 'other@example.com', name: '山田 次郎' }]
    const preview = previewAccess(others, saved, '営業部')
    expect(preview.find((m) => m.userId === 'u_member')).toMatchObject({ read: true, write: true, decidedBy: { subjectType: 'department' } })
    expect(preview.find((m) => m.userId === 'u_other')).toMatchObject({ read: true, write: false })
    // A draft carries no memberIds: who belongs comes from the lookup (nobody when unknown).
    const lookup = { name: () => '営業部', memberIds: (id: string) => (id === 'd_sales' ? ['u_other'] : undefined) }
    const drafted = previewAccess(others, rulesFromDraft(draft), '営業部', lookup)
    expect(drafted.find((m) => m.userId === 'u_other')?.write).toBe(true)
    expect(drafted.find((m) => m.userId === 'u_member')?.write).toBe(false)
    expect(previewAccess(others, rulesFromDraft(draft), '営業部').find((m) => m.userId === 'u_other')?.write).toBe(false)
  })

  it('describes a rule set in one line', () => {
    expect(describeRules([rule('everyone', null, true)], members)).toBe('全員')
    expect(describeRules([rule('everyone', null, false), rule('user', 'u_member', true)], members)).toBe('指定した人だけ（田中 太郎）')
    expect(describeRules([rule('everyone', null, false)], members)).toBe('指定した人だけ（オーナーと管理者のみ）')
  })
})
