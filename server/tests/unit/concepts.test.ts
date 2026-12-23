/**
 * The concept registry (tests/helpers/concepts.ts) holds every table, operation namespace and service area, and the
 * structure follows it: a table is written only from its owner area, an operation's namespace is owned by the area
 * its tools come from. What broke that on 2026-12-21 is listed in concepts-found.json and only shrinks; anything new
 * needs an approved line in service-areas-allowances.txt.
 */
import { describe, expect, it } from 'vitest'
import { CONCEPTS, SOURCE_AREAS, foundGrowth, readFound, schemaTables, tableOwners, writerArea, writes } from '../helpers/concepts'
import { AREAS, readAllowances, type Area } from '../helpers/service-areas'
import { OPERATIONS } from '../../src/services/operations/registry'

const REGISTRY = 'server/tests/helpers/concepts.ts の CONCEPTS'
const ALLOW = 'server/tests/unit/service-areas-allowances.txt'
const today = new Date().toISOString().slice(0, 10)
const { allowances } = readAllowances()
const approved = (key: string) => allowances.some(a => a.key === key && a.approved && a.until >= today)

const { tables, rebuild } = schemaTables()
const owners = tableOwners()
const namespaceOf = (name: string) => name.split('.')[0]
const opOwners = new Map<string, string[]>()
for (const c of CONCEPTS) for (const ns of c.ops ?? []) opOwners.set(ns, [...(opOwners.get(ns) ?? []), c.id])

/** Today's breaks of ② and ③, as the found list and the allowances name them. */
function breaks(): { writes: string[]; ops: string[] } {
  const crossWrites = writes(new Set(tables)).flatMap(w => {
    const owner = owners.get(w.table)?.[0]
    const area = writerArea(w.file)
    return owner?.area && area && owner.area !== area ? [`${w.file} ${w.table}`] : []
  })
  const crossOps = OPERATIONS.flatMap(op => {
    const owner = CONCEPTS.find(c => c.ops?.includes(namespaceOf(op.name)))
    const from = SOURCE_AREAS[op.source]
    return owner && from && owner.area !== from ? [op.name] : []
  })
  return { writes: crossWrites.sort(), ops: crossOps.sort() }
}

describe('概念の台帳：新しい表・操作の名前空間・区画は、台帳に載せてから', () => {
  it('スキーマが作る表は、どれも台帳のちょうど1つの概念にあり、台帳はない表を書かない', () => {
    const missing = tables.filter(t => !owners.has(t))
    expect(missing, `台帳にない表です。${REGISTRY} の、持ち主の区画の概念の tables に足してください（同じ役目の概念がもうないか、先に見比べてください）`).toEqual([])
    const twice = [...owners].filter(([, cs]) => cs.length > 1).map(([t, cs]) => `${t}（${cs.map(c => c.id).join('・')}）`)
    expect(twice, '1つの表は1つの概念だけが持ちます').toEqual([])
    const gone = [...owners.keys()].filter(t => !tables.includes(t))
    expect(gone, `スキーマにない表が台帳にあります。${REGISTRY} から外してください`).toEqual([])
    expect(rebuild.every(t => owners.has(t.replace(/_(rebuilt|next)$/, ''))), 'a rebuild table belongs to a registered table').toBe(true)
  })

  it('業務の操作の名前空間は、どれも台帳のちょうど1つの概念にあり、台帳はない名前空間を書かない', () => {
    const now = [...new Set(OPERATIONS.map(op => namespaceOf(op.name)))]
    const missing = now.filter(ns => !opOwners.has(ns))
    expect(missing, `台帳にない操作の名前空間です。${REGISTRY} の、その操作の道具を持つ区画の概念に ops: ['<名前空間>'] を足してください`).toEqual([])
    expect([...opOwners].filter(([, ids]) => ids.length > 1).map(([ns]) => ns), '1つの名前空間は1つの概念だけが持ちます').toEqual([])
    expect([...opOwners.keys()].filter(ns => !now.includes(ns)), `どの操作も使っていない名前空間が台帳にあります。${REGISTRY} から外してください`).toEqual([])
  })

  it('区画はどれも1つ以上の概念を持ち、予定の概念（区画が未定）は表も操作も持たない', () => {
    const areas = Object.keys(AREAS) as Area[]
    expect(areas.filter(a => !CONCEPTS.some(c => c.area === a)), `概念のない区画です。${REGISTRY} に、その区画の概念を足してください`).toEqual([])
    expect(CONCEPTS.filter(c => c.area === null && (c.tables.length > 0 || (c.ops ?? []).length > 0)).map(c => c.id),
      '表か操作ができた概念には、持ち主の区画（area）を決めてください').toEqual([])
    expect(new Set(CONCEPTS.map(c => c.id)).size).toBe(CONCEPTS.length)
    const dangling = CONCEPTS.flatMap(c => Object.keys(c.differsFrom ?? {}).filter(id => !CONCEPTS.some(o => o.id === id)).map(id => `${c.id} → ${id}`))
    expect(dangling, 'differsFrom names a concept that is not registered').toEqual([])
  })

  it('操作の道具の出どころ（source）は、どれも区画が決まっている', () => {
    const unknown = [...new Set(OPERATIONS.map(op => op.source))].filter(s => !SOURCE_AREAS[s])
    expect(unknown, `区画の決まっていない道具の出どころです。server/tests/helpers/concepts.ts の SOURCE_AREAS に足してください`).toEqual([])
  })
})

describe('表を書くのは持ち主の区画だけ、操作の名前空間は道具の区画のもの（見つかったものは減るだけ）', () => {
  const found = readFound()
  const now = breaks()

  it('表を書くファイルは、どれも区画が決まっている', () => {
    const files = [...new Set(writes(new Set(tables)).map(w => w.file))]
    expect(files.filter(f => writerArea(f) === null),
      'この表を書くファイルの区画が分かりません。同じ名前のサービスを置くか、server/tests/helpers/concepts.ts の WRITER_AREAS に足してください').toEqual([])
  })

  it('持ち主でない区画からの表の書き込みは、2026-12-21 に見つかったものか、承認された行があるものだけ', () => {
    const made = now.writes.filter(w => !found.writes.includes(w) && !approved(`write ${w}`))
    expect(made, `持ち主でない区画から表を書いています。持ち主の区画の道具（port）を通して書いてください。どうしても要るなら ${ALLOW} に「write <file> <table>  # 理由: … 期限: YYYY-MM-DD 承認: 未」を足し、オーナーの承認をもらってください`).toEqual([])
    expect(found.writes.filter(w => !now.writes.includes(w)), 'もう起きていません。server/tests/unit/concepts-found.json から外してください（見つかったものは減るだけ）').toEqual([])
  })

  it('名前空間の持ち主と道具の区画が違う操作は、2026-12-21 に見つかったものか、承認された行があるものだけ', () => {
    const made = now.ops.filter(o => !found.ops.includes(o) && !approved(`op ${o}`))
    expect(made, `この操作の名前空間の持ち主と、道具（source）の区画が違います。名前空間を道具の区画のものにするか、${ALLOW} に「op <操作の名前>  # 理由: … 期限: YYYY-MM-DD 承認: 未」を足し、オーナーの承認をもらってください`).toEqual([])
    expect(found.ops.filter(o => !now.ops.includes(o)), 'もう起きていません。server/tests/unit/concepts-found.json から外してください').toEqual([])
  })

  it('見つかったものの一覧は、基の版より増えると CI（--base）で落ちる', () => {
    expect(foundGrowth({ writes: ['a.ts t'], ops: [] }, { writes: ['a.ts t', 'b.ts u'], ops: ['x.y'] })).toEqual(['write b.ts u', 'op x.y'])
    expect(foundGrowth({ writes: ['a.ts t'], ops: ['x.y'] }, { writes: [], ops: [] })).toEqual([])
    expect(foundGrowth({}, { writes: ['a.ts t'], ops: [] }), 'a base without the list counts everything as new').toEqual(['write a.ts t'])
  })
})
