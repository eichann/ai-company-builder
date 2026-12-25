/**
 * A linked file is put on a mail only while its member may still have it, asked after the last await (services/mail/linked-files.ts).
 */
import { describe, expect, it } from 'vitest'
import { attachLinkedFile, type LinkedFilesDeps } from '../../src/services/mail/linked-files'
import { ok, type Outcome } from '../../src/services/outcome'
import type { Member } from '../../src/services/access'

const FILE = 'file-0123456789'
const asked = { companyId: 'co', userId: 'u' } as Member

/** Attach it, with `lost` happening once the copy was read and handed over, before the caller goes on. */
async function attachWhile(lost: (now: { linked: boolean; member: boolean; held: boolean }) => void) {
  const now = { linked: true, member: true, held: true }
  const deps = {
    record: () => ok({ links: now.linked ? [{ direction: 'out', drive: { fileId: FILE } }] : [] }),
    memberOf: () => (now.member ? asked : null),
    pdf: async (_m: Member, _f: string, still: () => boolean) => {
      expect(still()).toBe(true)
      lost(now)
      return ok({ name: '見積書.pdf', sha256: 'sha', bytesBase64: '' })
    },
  } as unknown as LinkedFilesDeps
  const put: string[] = []
  const draft = { state: 'draft', version: 1, meetingId: null, bundleId: 'project-1' }
  const r = await attachLinkedFile(deps, asked, { held: () => now.held }, () => ok({ draft }) as never, { linked: FILE, expectedVersion: 1 },
    (_m, file): Outcome<{ name: string }> => { put.push(file.name); return ok({ name: file.name }) })
  return { r, put }
}

describe('attachLinkedFile', () => {
  it('puts the copy on when nothing changed', async () => {
    expect(await attachWhile(() => {})).toEqual({ r: { ok: true, value: { name: '見積書.pdf', attached: 'sha' } }, put: ['見積書.pdf'] })
  })

  it.each(['linked', 'member', 'held'] as const)('puts nothing on when it was lost after the copy was read: %s', async what => {
    const { r, put } = await attachWhile(now => { now[what] = false })
    expect(r).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(put).toEqual([])
  })
})
