/**
 * A plugin write's type rules (`ok_by`) are judged as the engine judges ACB's own writes: the person `ok_by` names,
 * pressing on ACB's own screen, gives their OK by writing it themselves; their AI, a plugin's screen or anyone else does
 * not; and the refusal names the role by the plugin's own label.
 */
import { describe, expect, it } from 'vitest'
import type { Member } from '../../src/services/access'
import { createOperationChecks } from '../../src/services/plugin-operation-checks'
import type { ActivePlugin } from '../../src/services/plugins/plugins'
import { authorOks, type WriteAuthor } from '../../src/services/record-engine/external-writer'

type Asked = { writerOks?: (by: string) => boolean; roleLabel?: (role: string) => string | null }
type Handed = Asked & { type: string; recordId: string | null; author?: WriteAuthor }

function world() {
  const asked: Asked[] = []
  const checks = createOperationChecks({
    managedFolders: () => [],
    // The outside writer's own reading of the one writing (as external-writer.ts `unmetRules` does).
    writer: { unmetRules: (_c: string, w: Handed) => { asked.push({ roleLabel: w.roleLabel, writerOks: w.writerOks ?? (w.author && authorOks(w.type, w.recordId, w.author, () => new Set(w.author!.askedBy))) }); return null } },
  } as never)
  // u-delegate stands in for the absent manager: holds the role for the operation's `who`, never for the manager's own OK.
  // The company's own assignment (no record: a create) names u-manager too.
  checks.useRoles((_c, pluginId, recordId, role, userId, direct) => pluginId === 'p' && (recordId === 'deal-1' || recordId === null) && role === 'sales_manager'
    && (userId === 'u-manager' || (userId === 'u-delegate' && direct !== true)))
  const plugin = {
    pluginId: 'p',
    manifest: { objects: { deal: { recordType: 'deal' } }, roles: { sales_manager: { label: '営業の責任者' } } },
    mapping: { objects: { deal: { fields: {} } }, people: {} },
    types: { deal: { fields: {} } },
  } as unknown as ActivePlugin
  const write = (member: Member, actor: { kind: 'human' | 'ai'; via?: { plugin: string; version: string } }, recordId: string | null = 'deal-1') => {
    asked.length = 0
    checks.unmetRules('co', plugin, { object: 'deal', recordId, asked: {}, written: {}, by: actor, author: { member, actor, place: '営業部', askedBy: [] } })
    return asked[0]
  }
  return { write }
}

const as = (userId: string, role = 'member') => ({ companyId: 'co', userId, role }) as Member

describe('プラグインの操作も、ok_by に名指しされた人が自分で書けばその人の OK になる（本体と同じ1つの決まり）', () => {
  it('役割を持つ人・管理者が ACB の画面で書く時だけ OK。AI・プラグインの画面・ほかの人は OK にならない', () => {
    const { write } = world()
    expect(write(as('u-manager'), { kind: 'human' }).writerOks?.('role:sales_manager')).toBe(true)
    expect(write(as('u-admin', 'admin'), { kind: 'human' }).writerOks?.('role:sales_manager')).toBe(true)
    expect(write(as('u-other'), { kind: 'human' }).writerOks?.('role:sales_manager')).toBe(false)
    expect(write(as('u-delegate'), { kind: 'human' }).writerOks?.('role:sales_manager')).toBe(false)
    expect(write(as('u-manager'), { kind: 'ai' }).writerOks?.('role:sales_manager')).toBe(false)
    expect(write(as('u-manager'), { kind: 'human', via: { plugin: 'p', version: '1.0.0' } }).writerOks?.('role:sales_manager')).toBe(false)
  })

  it('断りでは、OK が要る役割をプラグインの付けた名前で言う', () => {
    const { write } = world()
    expect(write(as('u-other'), { kind: 'human' }).roleLabel?.('sales_manager')).toBe('営業の責任者')
  })

  it('作る時（記録がまだない）は、会社の割り当てでその役割を持つ人が書けば OK。代理・ほかの人・AI は OK にならない', () => {
    const { write } = world()
    expect(write(as('u-manager'), { kind: 'human' }, null).writerOks?.('role:sales_manager')).toBe(true)
    expect(write(as('u-delegate'), { kind: 'human' }, null).writerOks?.('role:sales_manager')).toBe(false)
    expect(write(as('u-other'), { kind: 'human' }, null).writerOks?.('role:sales_manager')).toBe(false)
    expect(write(as('u-manager'), { kind: 'ai' }, null).writerOks?.('role:sales_manager')).toBe(false)
  })
})
