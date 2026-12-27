// The list's card in the window and the table the AI names (electron/features/browser/list-ipc.ts). Guards: a card is read
// and pressed only from a window that shows its consultation, an act only in its own shape; the AI's request names a file
// and headings, is given with nothing else, and hears no value of the table.
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { registerBrowserListIpc, startListFromFile } from '../electron/features/browser/list-ipc'
import type { BrowserListStart } from '../electron/features/browser/list-work'
import { createBrowserWorkTool } from '../electron/browser-request/inspect-tool'
import { BROWSER_LIST_TOOL_WORDS as T } from '../shared/browser-list-card'
import { BROWSER_WORK_WORDS as W } from '../shared/browser-frame-writes'

const CARD = `bq_${'1'.repeat(32)}`
type Handler = (event: { window: string }, ...args: unknown[]) => Promise<{ ok: boolean; message?: string }>

it('only a window showing the consultation reads or presses it, and only an act of the card', async () => {
  const handlers = new Map<string, Handler>()
  const did: unknown[] = []
  registerBrowserListIpc({ handle: (c: string, h: Handler) => { handlers.set(c, h) } } as never, {
    lists: {
      placeOf: (_c, id) => (id === CARD ? { conversationId: 'c-1' } : null),
      view: () => ({ ok: true, view: { siteLabel: 'daicho.example.test' } }) as never,
      act: async (_c, _id, a) => { did.push(a); return { ok: true, view: {} } as never },
    },
    showsConsultation: (event, company, conversation) => (event as unknown as { window: string }).window === `${company}/${conversation}`,
    openSite: (_c, host) => { did.push(host); return { ok: true } },
  })
  const [card, act] = [handlers.get('browserLists:card')!, handlers.get('browserLists:act')!]
  const [here, other] = [{ window: 'co-1/c-1' }, { window: 'co-1/c-2' }]
  assert.equal((await card(here, 'co-1', CARD)).ok, true)
  assert.equal((await card(other, 'co-1', CARD)).message, T.notMainWindow)
  assert.equal((await act(other, 'co-1', CARD, { do: 'press', edits: { cells: {}, go: {} } })).ok, false)
  assert.equal((await card(here, 'co-1', 'bf_1')).ok, false)
  for (const bad of [null, { do: 'send' }, { do: 'first', row: -1, pressed: true }, { do: 'press' }, { do: 'edit', edits: { cells: { 0: { 0: 1 } }, go: {} } }, { do: 'answer', row: 0, was: 'yes' }]) {
    assert.equal((await act(here, 'co-1', CARD, bad)).ok, false, JSON.stringify(bad))
  }
  assert.deepEqual(did, [])
  await act(here, 'co-1', CARD, { do: 'open-site' })
  await act(here, 'co-1', CARD, { do: 'first', row: 0, pressed: true, more: 1 })
  assert.deepEqual(did, ['daicho.example.test', { do: 'first', row: 0, pressed: true }])
})

it('the AI names a CSV and headings, with nothing beside them; the table goes from the file to the list, not through its words', async () => {
  const started: BrowserListStart[] = []
  let disposed = 0
  let why: 'letters' | null = null
  const asked: unknown[] = []
  const list = startListFromFile({
    lists: { asker: () => () => true, start: (i) => { started.push(i); return { words: T.started(i.table.rows.length) } } },
    files: () => ({ prepare: async (p) => (p === '表/机.csv' ? { ok: true, prepared: { file: { folder: '表', name: '机.csv', bytes: new TextEncoder().encode('品名\n窓の机') } } as never } : { ok: false, why: 'place' }), dispose: async () => { disposed++ } }),
    makerOf: (...where) => { asked.push(where); return 'c-1' },
    readTable: (b) => { const [h, ...r] = new TextDecoder().decode(b).split('\n'); return why ? { ok: false, why } : { ok: true, table: { columns: [h], rows: r.map(x => [x]) } } },
  })
  const tool = createBrowserWorkTool(async () => ({ words: 'one' }), ['daicho.example.test'], i => list({ ...i, signal: new AbortController().signal, companyId: 'co-1', conversationId: 'c-1', companyRoot: '/x', onCard: () => {} }))
  const ask = { site: 'daicho.example.test', task: '机を登録する', skill: 'shelf', list: { file: '表/机.csv', columns: [{ column: '品名', label: '名前' }] } }
  const words = await tool.execute(ask)
  assert.equal(words, T.started(1))
  assert.ok(!words.includes('窓の机'))
  assert.deepEqual([started[0].table, started[0].columns, disposed], [{ columns: ['品名'], rows: [['窓の机']] }, ask.list.columns, 1])
  // The card names the file, and says so when the AI made it here.
  assert.deepEqual([started[0].file, asked], [{ path: '表/机.csv', byAi: true }, [['co-1', '表/机.csv']]])
  const other = createBrowserWorkTool(async () => ({ words: 'one' }), [], async () => ({ words: 'list' }))
  assert.equal(await other.execute({ ...ask, skill: undefined }), T.noSkill)
  for (const more of [{ values: [{ label: 'a', value: 'b' }] }, { trial: true }, { items: ['x'] }, { files: ['a.pdf'] }, { remind: { record: 'r1', title: '貸出', steps: [{ name: '承認', people: [{ name: '柏木 透' }] }] } }]) assert.equal(await other.execute({ ...ask, ...more }), T.alone, JSON.stringify(more))
  assert.equal(await createBrowserWorkTool(async () => ({ words: 'one' })).execute(ask), W.badInput)
  why = 'letters'
  const again = createBrowserWorkTool(async () => ({ words: 'one' }), [], i => list({ ...i, signal: new AbortController().signal, companyId: 'co-1', conversationId: 'c-1', companyRoot: '/x', onCard: () => {} }))
  assert.equal(await again.execute(ask), T.fileLetters)
  assert.equal(await again.execute({ ...ask, list: { ...ask.list, file: '../机.csv' } }), T.badFile)
  assert.equal(started.length, 1)
  // Begun once, a turn asks for no other.
  why = null
  assert.equal(await again.execute(ask), T.started(1))
  // Begun is not finished: the same reply goes on to no site, this one or another.
  for (const site of [ask.site, 'yoyaku.example.test']) assert.equal(await again.execute({ ...ask, site }), W.notSettled)
})
