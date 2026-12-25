/** `seen_on_site` (shared/core/seen-on-site.ts): a declaration that could not be carried out is refused when the type is read. */
import { describe, expect, it } from 'vitest'
import { compareTypeDefinitions, parseTypeFile } from '../../../shared/core/record-types'

const SEEN = '{ key: no, page: url, at: looked_at, action: looked, words: { waiting: [承認待ち, 審査中], done: [承認済み] }, state_heading: [状態], key_heading: [申請番号] }'
const LOOKED = '{ label: 見た, who: [anyone, ai], args: { state_there: choice, looked_at: datetime } }'
const parse = ({ seen = SEEN, looked = LOOKED, field = 'kind: choice, source: server, on_create: refuse, options: [waiting, done, lost]', at = 'kind: datetime, source: server, on_create: refuse', more = '', fields = '', version = 1 } = {}) => parseTypeFile('visit', `---
label: 見本
version: ${version}
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  no: { label: 番号, kind: text, source: server }
  url: { label: ページ, kind: text, source: server }
  looked_at: { label: 見た日時, ${at} }
  state_there: { label: 様子, ${field}${seen ? `, seen_on_site: ${seen}` : ''} }
${fields}states: [open, closed]
actions:
  looked: ${looked}
${more}---
`)
const def = (o?: Parameters<typeof parse>[0]) => { const r = parse(o); if (!r.ok) throw new Error(r.errors.join('\n')); return r.definition }
const errors = (o: Parameters<typeof parse>[0]) => { const r = parse(o); return r.ok ? '' : r.errors.join('\n') }

describe('what a site shows of a record (`seen_on_site`)', () => {
  it('is kept as written, and left out where it is not', () => {
    expect(def().fields.state_there.seenOnSite).toEqual({ key: 'no', page: 'url', at: 'looked_at', action: 'looked', words: { waiting: ['承認待ち', '審査中'], done: ['承認済み'] }, stateHeading: ['状態'], keyHeading: ['申請番号'] })
    expect('seenOnSite' in def({ seen: '' }).fields.state_there).toBe(false)
  })

  it('names the site\'s words once each, for the field\'s own choices', () => {
    for (const words of ['{}', '{ waiting: [] }', '{ gone: [無し] }', '{ waiting: 承認待ち }', '{ waiting: [承認], done: [承認] }', '{ waiting: [ＯＫ], done: [OK] }', '{ waiting: [" "] }']) {
      expect(errors({ seen: SEEN.replace(/words: \{.*?\}/, `words: ${words}`) }), words).toContain('words')
    }
    expect(errors({ seen: SEEN.replace('key: no, ', '') })).toContain('key を書いてください')
    expect(errors({ seen: SEEN.replace('{ key', '{ line: 3, key') })).toContain('知らない項目「line」')
  })

  it('names the heading of the state, and may name the number\'s', () => {
    expect(def({ seen: SEEN.replace(', key_heading: [申請番号]', '') }).fields.state_there.seenOnSite).not.toHaveProperty('keyHeading')
    expect(errors({ seen: SEEN.replace(', state_heading: [状態]', '') })).toContain('state_heading')
    for (const heading of ['状態', '[]', '[" "]', '[承認済み]', '[申請番号]', '[状態, 状態]']) expect(errors({ seen: SEEN.replace('state_heading: [状態]', `state_heading: ${heading}`) }), heading).toContain('state_heading')
    expect(errors({ seen: SEEN.replace('[申請番号]', '申請番号') })).toContain('key_heading')
  })

  it('names fields and an action that can keep what was seen', () => {
    expect(errors({ field: 'kind: text, source: server' })).toContain('kind: choice')
    expect(errors({ seen: SEEN.replace('key: no', 'key: nowhere') })).toContain('key（番号）')
    expect(errors({ seen: SEEN.replace('page: url', 'page: no') })).toContain('別々の欄')
    expect(errors({ at: 'kind: date, source: server, on_create: refuse', looked: LOOKED.replace('datetime', 'date') })).toContain('at（見た日時）')
    expect(errors({ seen: SEEN.replace('action: looked', 'action: gone') })).toContain('action')
    expect(errors({ looked: '{ label: 見た, who: [ai], args: { state_there: choice } }' })).toContain('2つだけ')
    expect(errors({ looked: LOOKED.replace(' }', ', no: text }') })).toContain('2つだけ')
    expect(errors({ looked: LOOKED.replace(/ \}$/, ', optional: [looked_at] }') })).toContain('2つだけ')
  })

  it('is kept by the AI: an action it may not run would never keep anything', () => {
    expect(errors({ looked: LOOKED.replace('[anyone, ai]', '[dept_manager]') })).toContain('who に ai')
  })

  it('is not left to an AI that no record of the type would let: `who: [ai]` alone needs a person the record is for', () => {
    const alone = LOOKED.replace('[anyone, ai]', '[ai]')
    expect(errors({ looked: alone })).toContain('who が ai だけ')
    expect(errors({ looked: alone, fields: '  assignee: { label: 担当, kind: person, source: server }\n' })).toBe('')
    expect(errors({ looked: alone, fields: '  assignee: { label: 担当, kind: text, source: server }\n' })).toContain('who が ai だけ')
  })

  const MEANS = 'means: { waiting: waiting, done: done }'
  const more = (extra: string) => SEEN.replace(/ \}$/, `, ${extra} }`)
  const turn = (t: string) => errors({ seen: more(`${MEANS}, turn: ${t}`) })

  it('may say what each choice means to somebody waiting, of the choices the site says', () => {
    expect(def({ seen: more('means: { waiting: waiting, done: cannot_go_on }') }).fields.state_there.seenOnSite).toMatchObject({ means: { waiting: 'waiting', done: 'cannot_go_on' } })
    for (const means of ['{}', '{ lost: done }', '{ waiting: later }', 'waiting']) expect(errors({ seen: more(`means: ${means}`) }), means).toContain('means')
  })

  it('may name the lists of one site it stands in, in the order they are looked at', () => {
    const lists = (l: string) => more(`lists: [${l}]`)
    const [a, b] = ['"https://site.example/list/open"', '"https://site.example/list?of=over"']
    expect(def({ seen: lists(`${a}, ${b}`) }).fields.state_there.seenOnSite?.lists).toEqual(['https://site.example/list/open', 'https://site.example/list?of=over'])
    for (const bad of [
      '', 'x', `${a}, ${a}`, `${a}, "https://other.example/list"`, '"http://site.example/list"', '"https://site.example:8443/list"', '"https://u:p@site.example/list"', '"https://site.example/#/list"',
      Array.from({ length: 6 }, (_, i) => `"https://site.example/${i}"`).join(', '),
    ]) expect(errors({ seen: lists(bad) }), bad).toContain('lists')
    expect(errors({ seen: lists(a).replace(', key_heading: [申請番号]', '') })).toContain('key_heading（番号の列の見出し）')
  })

  it('may say how to read whose turn it is, or that one person settles it', () => {
    const read = (t: string) => def({ seen: more(`${MEANS}, turn: ${t}`) }).fields.state_there.seenOnSite?.turn
    expect(read('{ only_one: true }')).toEqual({ onlyOne: true })
    expect(read('{ who: [担当], none: [なし], after: [申請日] }')).toEqual({ who: ['担当'], none: ['なし'], after: ['申請日'] })
    expect(read('{ step: [いまの段階] }')).toEqual({ step: ['いまの段階'] })
    expect(read('{ who: [担当], step: [段階] }')).toEqual({ who: ['担当'], step: ['段階'] })
  })

  it('refuses a way to read whose turn it is that could take one thing for another', () => {
    for (const [t, says] of [
      ['yes', 'の形で'], ['{ only_one: false }', 'only_one'], ['{ only_one: true, who: [承認者] }', 'only_one'], ['{ who: [承認者], turn: [x] }', '知らない項目「turn」'],
      ['{ who: [状態] }', '同じ見出し'], ['{ who: [承認者], step: [承認者] }', '同じ見出し'], ['{ step: [申請番号] }', '同じ見出し'], ['{ who: [承認者], after: 申請日 }', 'who'], ['{ none: [なし] }', 'who'], ['{}', 'who'],
    ]) expect(turn(t), t).toContain(says)
  })

  it('may say that whose turn it is stands in the table of the steps, with the state of each person', () => {
    const read = (t: string) => def({ seen: more(`${MEANS}, turn: ${t}`) }).fields.state_there.seenOnSite?.turn
    const least = 'step: [段階], who: [承認者], state: [結果], waiting: [承認待ち], done: [承認済み]'
    expect(read(`{ ${least} }`)).toEqual({ step: ['段階'], who: ['承認者'], state: ['結果'], says: { waiting: ['承認待ち'], done: ['承認済み'] } })
    expect(read(`{ ${least}, later: [未到達], skipped: [省略], returned: [差し戻し], empty: later, latest: bottom, number: [順番], same_name: one_step, all: [全員], any: [1人] }`)).toEqual({
      step: ['段階'], who: ['承認者'], number: ['順番'], sameName: 'one_step', how: { words: { all: ['全員'], any: ['1人'] } }, state: ['結果'], empty: 'later', latest: 'bottom',
      says: { waiting: ['承認待ち'], done: ['承認済み'], later: ['未到達'], skipped: ['省略'], returned: ['差し戻し'] },
    })
    // The thing's own state may stand under the same word elsewhere on the page.
    expect(read(`{ ${least.replace('[結果]', '[状態]')} }`)).toMatchObject({ state: ['状態'] })
    for (const [t, says] of [
      [least.replace(', done: [承認済み]', ''), 'done'], [least.replace(', waiting: [承認待ち]', ''), 'waiting'], [least.replace('[承認者]', '[段階]'), '2度'], [least.replace('[結果]', '[承認者]'), '同じ見出し'],
      [least.replace('[承認者]', '[申請番号]'), '同じ見出し'], [least.replace('[承認済み]', '[承認待ち]'), '同じ言葉'], [`${least}, later: 未到達`, '見出しと言葉'], [`${least}, empty: done`, 'empty'], [`${least}, latest: first`, 'latest'],
      [`${least}, same_name: yes`, 'same_name'], [`${least}, after: [申請日]`, '知らない項目「after」'], [`${least}, only_one: true`, 'only_one'],
    ]) expect(turn(`{ ${t} }`), t).toContain(says)
  })

  it('reads the steps by one rule before it is sent and while it waits', () => {
    const steps = 'step: [段階], who: [承認者]', both = (a: string, b: string) => errors({ seen: more(`${MEANS}, turn: { ${steps}, state: [結果], waiting: [承認待ち], done: [承認済み]${a} }, route: { ${steps}${b} }`) })
    for (const how of ['', ', same_name: one_step', ', all: [全員], any: [1人]']) expect(both(how, how), how).toBe('')
    for (const [a, b] of [[', same_name: one_step', ''], ['', ', same_name: one_step'], [', all: [全員]', ''], [', all: [全員]', ', all: [みんな]']]) expect(both(a, b), a + b).toContain('同じように')
  })

  it('needs the number\'s heading and a choice that waits to read whose turn it is', () => {
    const one = 'turn: { only_one: true }'
    for (const seen of [more(one), more(`means: { done: done }, ${one}`), more(`${MEANS}, ${one}`).replace(', key_heading: [申請番号]', '')]) expect(errors({ seen }), seen).toContain('key_heading と')
  })

  it('may say how the steps and their people stand on the page it is sent from', () => {
    const read = (r: string) => def({ seen: more(`route: ${r}`) }).fields.state_there.seenOnSite?.route
    expect(read('{ step: [段階], who: [承認者] }')).toEqual({ step: ['段階'], who: ['承認者'] })
    expect(read('{ step: [段階], who: [承認者], number: [順番], none: [未選択], how: [決まり方], all: [全員], look: [確認] }'))
      .toEqual({ step: ['段階'], who: ['承認者'], number: ['順番'], none: ['未選択'], how: { heading: ['決まり方'], words: { all: ['全員'], look: ['確認'] } } })
    for (const [r, says] of [
      ['yes', 'の形で'], ['{ step: [段階] }', 'who'], ['{ step: [段階], who: [段階] }', '2度'], ['{ step: [段階], who: [承認者], turn: [x] }', '知らない項目「turn」'],
      ['{ step: [段階], who: [承認者], how: [決まり方] }', 'all'], ['{ step: [段階], who: [承認者], all: [全員], any: [全員] }', '2度'],
    ]) expect(errors({ seen: more(`route: ${r}`) }), r).toContain(says)
  })

  it('only keeps: looking again moves nothing on and tells nobody', () => {
    for (const more of ['to: closed', 'note: required', 'approval: prior', 'decision: true']) expect(errors({ looked: LOOKED.replace(/ \}$/, `, ${more} }`) }), more).toContain('残すだけの操作')
  })

  it('is the only way the AI, or the making of a record, can fill the field', () => {
    expect(errors({ field: 'kind: choice, source: server, options: [waiting, done]' })).toContain('on_create: refuse')
    expect(errors({ at: 'kind: datetime, source: server' })).toContain('on_create: refuse')
    const other = (who: string) => `  set: { label: 直す, who: [${who}], args: { state_there: choice } }\n`
    expect(errors({ more: other('ai') })).toContain('「looked」のほかには書けません')
    expect(errors({ more: other('dept_manager') })).toBe('')
  })

  it('may be added, changed and dropped by a later version: what was recorded stays', () => {
    const [none, some] = [def({ seen: '' }), def({ version: 2 })]
    expect(compareTypeDefinitions(none, some)).toMatchObject({ changed: true, breaking: [], versionProblem: null })
    expect(compareTypeDefinitions(some, { ...none, version: 3 }).breaking).toEqual([])
  })
})
