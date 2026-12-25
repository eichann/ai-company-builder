/** `seen_on_site` (shared/core/seen-on-site.ts): a declaration that could not be carried out is refused when the type is read. */
import { describe, expect, it } from 'vitest'
import { compareTypeDefinitions, parseTypeFile } from '../../../shared/core/record-types'

const SEEN = '{ key: no, page: url, at: looked_at, action: looked, words: { waiting: [承認待ち, 審査中], done: [承認済み] }, state_heading: [状態], key_heading: [申請番号] }'
const LOOKED = '{ label: 見た, who: [ai], args: { state_there: choice, looked_at: datetime } }'
const parse = ({ seen = SEEN, looked = LOOKED, field = 'kind: choice, source: server, on_create: refuse, options: [waiting, done, lost]', at = 'kind: datetime, source: server, on_create: refuse', more = '', version = 1 } = {}) => parseTypeFile('visit', `---
label: 見本
version: ${version}
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  no: { label: 番号, kind: text, source: server }
  url: { label: ページ, kind: text, source: server }
  looked_at: { label: 見た日時, ${at} }
  state_there: { label: 様子, ${field}${seen ? `, seen_on_site: ${seen}` : ''} }
states: [open, closed]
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
    expect(errors({ looked: LOOKED.replace('[ai]', '[dept_manager]') })).toContain('who に ai')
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
