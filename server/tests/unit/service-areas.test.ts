/**
 * The services are grouped into areas (tests/helpers/service-areas.ts, one table), and what crosses
 * between areas only shrinks: so a change inside an area is a change nobody else sees.
 *
 * - every service file is in exactly one area, and the table names no file that is gone;
 * - the import statements from one area into another, counted per pair, never grow; and fewer fails
 *   until service-areas-baseline.json is lowered in the same change (`pnpm tsx
 *   tests/helpers/service-areas.ts --update`), so the next change cannot quietly use up the room;
 * - the names another area (or routes, composition, cli, lib, adapters) takes from an area — its entry —
 *   never grow: a new cross-area import of a name that is not already taken fails;
 * - an area moved into services/<area>/ is imported from outside it only through its index.ts, and the
 *   index exports only names someone outside actually takes;
 * - an area's entrance (how many names it gives) only shrinks;
 * - the baseline itself is raised only with an approved line in service-areas-allowances.txt: CI's Lint job runs
 *   `tsx tests/helpers/service-areas.ts --base <base commit>` (its functions are tested here). An approved name (`entry`)
 *   is one line: the entrance it makes larger needs no second one.
 */
import { describe, expect, it } from 'vitest'
import { existsSync } from 'fs'
import { join } from 'path'
import { AREAS, FOLDER_AREAS, SERVICES, allowanceMessage, idleLines, parseAllowances, raisesOver, readAllowances, readBaseline, summarize, survey, uncovered, type Area, type Summary } from '../helpers/service-areas'

const s = survey()
const now = summarize(s)
const base = readBaseline()
const UPDATE = 'run `pnpm tsx tests/helpers/service-areas.ts --update` in server/ and commit the lower baseline'

describe('service areas', () => {
  it('puts every service file in one area, and lists no file that is gone', () => {
    expect(s.files.filter(f => f.area === null).map(f => f.path),
      'a new service file: add it to an area in tests/helpers/service-areas.ts').toEqual([])
    const gone = Object.values(AREAS).flatMap(a => a.files)
      .filter(f => !existsSync(join(SERVICES, f.endsWith('/') ? f : f + '.ts')))
    expect(gone, 'listed in AREAS but not in services/').toEqual([])
  })

  it('imports from one area into another never grow (and a drop lowers the baseline)', () => {
    const grown = Object.entries(now.edges).filter(([k, v]) => v > (base.edges[k] ?? 0))
      .map(([k, v]) => `${k}: ${base.edges[k] ?? 0} → ${v}`)
    expect(grown, 'a new import across areas: use what the area already gives, or move the code into the area '
      + '(増やすなら `pnpm tsx tests/helpers/service-areas.ts --update` が、service-areas-allowances.txt に足す承認の行を示します)').toEqual([])
    const shrunk = Object.entries(base.edges).filter(([k, v]) => (now.edges[k] ?? 0) < v)
      .map(([k, v]) => `${k}: ${v} → ${now.edges[k] ?? 0}`)
    expect(shrunk, `fewer imports across areas — ${UPDATE}`).toEqual([])
  })

  for (const [label, key] of [['other areas', 'usedByAreas'], ['routes, composition, cli, lib', 'usedByOutside']] as const) {
    it(`takes from an area only names ${label} already take (its entry), and a drop lowers the baseline`, () => {
      for (const area of Object.keys(AREAS) as Area[]) {
        const was = new Set(base[key][area] ?? [])
        const is = new Set(now[key][area])
        const added = [...is].filter(n => !was.has(n))
        const offenders = s.uses
          .filter(u => u.toArea === area && u.fromArea !== area && (key === 'usedByOutside') === (u.fromArea === 'outside'))
          .filter(u => u.names.some(n => added.some(a => a === n || a.endsWith(`#${n}`))))
          .map(u => `${u.from} → services/${u.target}`)
        expect(added, `${area}: a name taken from outside the area that is not in its entry (${offenders.join(', ')})`).toEqual([])
        expect([...was].filter(n => !is.has(n)), `${area}: no longer taken from outside — ${UPDATE}`).toEqual([])
      }
    })
  }

  it('reaches an area that has its own folder only through its index', () => {
    for (const area of FOLDER_AREAS) {
      const deep = s.uses.filter(u => u.toArea === area && u.fromArea !== area && u.target !== `${area}/index`)
        .map(u => `${u.from} → services/${u.target}`)
      expect(deep, `import ${area} through services/${area}/index.ts`).toEqual([])
      const index = s.files.find(f => f.path === `${area}/index`)
      expect(index, `services/${area}/index.ts`).toBeDefined()
      const taken = new Set([...now.usedByAreas[area], ...now.usedByOutside[area]])
      expect(index!.exported.filter(n => !taken.has(n)),
        `services/${area}/index.ts exports a name nobody outside ${area} takes: drop it from the entry`).toEqual([])
    }
  })

  it('区画の入口（index.ts が出す名前の数、平らな区画は外から使われている名前の数）は減るだけ', () => {
    for (const area of Object.keys(AREAS) as Area[]) {
      const was = base.entrance?.[area]
      expect(was, `${area}: the baseline has no entrance count — ${UPDATE}`).toBeDefined()
      expect(now.entrance[area], `${area}: 入口の名前が基準より増えています（${was} → ${now.entrance[area]}）。増やすなら service-areas-allowances.txt に承認の行が要ります`).toBeLessThanOrEqual(was!)
      expect(now.entrance[area], `${area}: the entrance gives fewer names — ${UPDATE}`).toBe(was)
    }
  })

  it('承認の行が読めない形なら落ちる（書き損じを「行がない」と同じに扱わない）', () => {
    expect(readAllowances().bad, 'service-areas-allowances.txt: a line that does not read').toEqual([])
  })

  it('書いても効かない行（共通の土台への edge、index の無い区画の entrance）があれば落ちる', () => {
    expect(idleLines(readAllowances().allowances), 'service-areas-allowances.txt: a line that allows nothing: remove it').toEqual([])
    const line = (what: string) => idleLines(parseAllowances(`${what} +1  # 理由: x 期限: 2027-01-31 承認: オーナー`).allowances).length === 1
    expect(['edge jobs→foundation', 'entrance records', 'entrance mail', 'edge jobs→records', 'edge foundation→jobs'].map(line)).toEqual([true, true, false, false, false])
  })
})

describe('基準を増やすには、承認された行が要る（PR の中で基準を書き上げても通らない）', () => {
  const all = <T>(f: (a: Area) => T) => Object.fromEntries((Object.keys(AREAS) as Area[]).map(a => [a, f(a)])) as Record<Area, T>
  const before: Partial<Summary> = { edges: { 'jobs→records': 2, 'jobs→foundation': 5 }, usedByAreas: all(a => (a === 'records' ? ['a#x'] : [])), usedByOutside: all(() => []), entrance: all(a => (a === 'records' ? 1 : 0)) }
  const after: Summary = { edges: { 'jobs→records': 3, 'jobs→foundation': 9 }, usedByAreas: all(a => (a === 'records' ? ['a#x', 'a#y'] : [])), usedByOutside: all(() => []), entrance: all(a => (a === 'records' ? 2 : 0)) }
  const lines = (approval: string, until = '2027-01-31', n = 1) => parseAllowances([
    `edge jobs→records +${n}  # 理由: x 期限: ${until} 承認: ${approval}`,
    `entry records a#y  # 理由: x 期限: ${until} 承認: ${approval}`,
  ].join('\n')).allowances

  it('増えた区画のまたぎ・新しく使われた名前・入口の大きさを数え、共通の土台への import は数えない', () => {
    expect(raisesOver(before, after)).toEqual([
      { key: 'edge jobs→records', by: 1 },
      { key: 'entry records a#y', by: 1 },
    ])
  })

  it('入口の増えは、新しい名前の行（entry）が兼ねる。名前で説明できない増えだけが、別の承認（entrance）を待つ', () => {
    // Two more exports, one new name taken: the other is a name nobody new takes.
    const wider = { ...after, edges: {}, entrance: { ...after.entrance, records: 3 } }
    expect(raisesOver(before, wider)).toEqual([{ key: 'entry records a#y', by: 1 }, { key: 'entrance records', by: 1 }])
    expect(uncovered(raisesOver(before, wider), lines('オーナー'), '2026-12-21')).toEqual([{ key: 'entrance records', by: 1 }])
    // `import * as` from an area's index takes no new export: it does not cover one.
    const star = { ...after, edges: {}, usedByAreas: { ...before.usedByAreas!, records: ['a#x', '*'] } }
    expect(raisesOver(before, star)).toEqual([{ key: 'entry records *', by: 1 }, { key: 'entrance records', by: 1 }])
    // A name already given, now taken from another area too, is no new name: the import across areas is what waits.
    const again = { ...after, edges: { 'mail→records': 1 }, usedByAreas: before.usedByAreas!, usedByOutside: { ...after.usedByOutside, records: ['a#x'] }, entrance: { ...after.entrance, records: 1 } }
    expect(raisesOver(before, again)).toEqual([{ key: 'edge mail→records', by: 1 }])
  })

  it('承認: 未・期限切れ・数の足りない行では通らず、承認された行の +N までが通る', () => {
    const raises = raisesOver(before, after)
    expect(uncovered(raises, lines('オーナー'), '2026-12-21')).toEqual([])
    expect(uncovered(raises, lines('未'), '2026-12-21').map(r => r.key)).toEqual(raises.map(r => r.key))
    expect(uncovered(raises, lines('未'), '2026-12-21', true), 'a local --update lets the author write the line first').toEqual([])
    expect(uncovered(raises, lines('オーナー', '2026-12-20'), '2026-12-21')).toHaveLength(2)
    expect(uncovered(raises, lines('オーナー', '2027-01-31', 0), '2026-12-21')).toEqual([{ key: 'edge jobs→records', by: 1 }])
  })

  it('読めない行は数えずに知らせ、落ちた時の文は足す行をそのまま示す', () => {
    const parsed = parseAllowances('# note\n\nedge jobs→records +1 理由なし\nentry records a#y  # 理由: x 期限: 2027-01-31 承認: 未\n')
    expect(parsed.bad).toEqual([3])
    // The concept registry's exceptions share the file (tests/helpers/concepts.ts).
    expect(parseAllowances('write adapters/sqlite/works.ts ai_runs  # 理由: x 期限: 2027-01-31 承認: オーナー\nop works.list  # 理由: x 期限: 2027-01-31 承認: 未').allowances
      .map(a => `${a.key} ${a.approved}`)).toEqual(['write adapters/sqlite/works.ts ai_runs true', 'op works.list false'])
    expect(parsed.allowances).toEqual([{ key: 'entry records a#y', by: 1, approved: false, until: '2027-01-31', line: 4 }])
    const message = allowanceMessage([{ key: 'edge jobs→records', by: 2 }, { key: 'entry records a#y', by: 1 }], parsed.allowances)
    expect(message).toContain('edge jobs→records +2  # 理由: ')
    expect(message).toContain('entry records a#y  # 理由: ')
    expect(message).toContain('承認を待っている行: server/tests/unit/service-areas-allowances.txt:4')
  })
})
