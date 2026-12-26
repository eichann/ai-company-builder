// 「段落の書き換え案」 (法人営業 段10): the consultation's AI proposes new words for one paragraph of a file a plugin's step made
// for a record; it writes nothing. The member's ［この段落を書き換える］ (the card's id only) rewrites that paragraph alone, after
// keeping the file's version in the backup history; not kept, not written. ［元に戻す］ only while nothing else changed it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AllowedRoots } from '../electron/allowed-roots'
import { createParagraphRewrites } from '../electron/features/plugins/paragraph-rewrites'
import { createPluginDocuments, documentVersion, paragraphSpans, paragraphsOf } from '../electron/features/plugins/documents'
import { paragraphProposalProvider } from '../electron/records/paragraph-proposal-tool'
import { isTempSaveFile } from '../shared/temp-save-file'
import { markedChange, PARAGRAPH_PROPOSAL_PART_TYPE, readParagraphProposalCard, shownChange, type ParagraphProposalCardRef } from '../shared/paragraph-proposals'
import type { RecordTurnAccess } from '../electron/records/api'

const REC = 'deal-abc123'
const DOC = '営業部/.personal/提案書/架空商事/提案書.md'
// Trailing spaces, three blank lines, the same paragraph twice: all outside the one rewritten must stay byte for byte.
const TEXT = '# 架空商事さま ご提案  \n\n導入の効果は月20時間です。\n根拠は下のとおり。\n\n\n\n同じ段落\n\n同じ段落\n\n以上\n'

function world(listed: string[] = [DOC], viaLink = false) {
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-para-')))
  // The company folder may be known by a link to it (another spelling of its place).
  const root = viaLink ? path.join(real, 'link') : real
  if (viaLink) { fs.mkdirSync(path.join(real, 'company')); fs.symlinkSync(path.join(real, 'company'), root) }
  const file = path.join(root, ...DOC.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, TEXT)
  let files: string[] | null = listed
  let n = 0
  let member: string | null = 'u-sato'
  let onId: (() => void) | null = null
  let onAside: (() => void) | null = null
  // The app's own check, knowing the folder as the member opened it.
  const allowed = new AllowedRoots()
  allowed.add(root)
  const rewrites = createParagraphRewrites({
    madeFiles: async (companyId, recordId) => (companyId === 'c1' && recordId === REC ? files : null),
    rootOf: async companyId => (companyId === 'c1' ? root : null),
    paths: allowed,
    memberId: () => member,
    onMovedAside: () => onAside?.(),
    newId: () => { onId?.(); return `card-${++n}` },
  })
  const kept = () => {
    const dir = path.join(fs.realpathSync(root), '.backups')
    return fs.existsSync(dir) ? fs.readdirSync(dir).map(d => fs.readFileSync(path.join(dir, d, ...DOC.split('/')), 'utf8')) : []
  }
  const para = (i: number) => paragraphSpans(fs.readFileSync(file, 'utf8'))[i]
  const propose = (i: number, text: string) => rewrites.propose('c1', { conversationId: 'conv-1', recordId: REC, path: DOC, version: documentVersion(fs.readFileSync(file, 'utf8')), changes: [{ paragraphId: para(i).id, text }] })
  const proposeAll = (at: Array<[number, string]>) => rewrites.propose('c1', { conversationId: 'conv-1', recordId: REC, path: DOC, version: documentVersion(fs.readFileSync(file, 'utf8')), changes: at.map(([i, text]) => ({ paragraphId: para(i).id, text })) })
  return {
    root, file, rewrites, kept, para, propose, proposeAll, list: (ps: string[] | null) => { files = ps }, as: (m: string | null) => { member = m },
    whileNaming: (f: (() => void) | null) => { onId = f }, afterAside: (f: (() => void) | null) => { onAside = f }, done: () => fs.rmSync(real, { recursive: true, force: true }),
  }
}

test('the AI\'s proposal writes nothing; the member\'s press rewrites that paragraph alone and keeps the version before', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '導入の効果は月30時間です。\n根拠は下のとおり。')
  assert.equal(p.ok, true)
  const card = (p as { card: ParagraphProposalCardRef }).card
  assert.deepEqual({ fileName: card.fileName, changes: card.changes }, { fileName: '提案書.md', changes: [{ before: '導入の効果は月20時間です。\n根拠は下のとおり。', after: '導入の効果は月30時間です。\n根拠は下のとおり。' }] })
  assert.ok(!JSON.stringify(card).includes('.personal'), 'the card holds the name, not the path')
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT, 'a proposal changes nothing')
  assert.deepEqual(w.kept(), [])

  assert.deepEqual(await w.rewrites.apply('c1', card.id), { kind: 'done' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT.replace('月20時間', '月30時間'), 'only that paragraph, every other byte as it was')
  assert.deepEqual(w.kept(), [TEXT])
  // Used once: a second press (or a replayed one) changes nothing more.
  assert.deepEqual(await w.rewrites.apply('c1', card.id), { kind: 'already' })
  assert.equal(w.kept().length, 1)
  // ［元に戻す］ while nothing else changed it: the bytes before, and what it undid is kept too.
  assert.deepEqual(await w.rewrites.undo('c1', card.id), { kind: 'undone' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT)
  assert.equal(w.kept().length, 2)
})

test('the second of two same paragraphs is the one rewritten (ids per occurrence)', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(3, '違う段落')
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'done' })
  assert.deepEqual(paragraphsOf(fs.readFileSync(w.file, 'utf8')).map(x => x.text), ['# 架空商事さま ご提案', '導入の効果は月20時間です。\n根拠は下のとおり。', '同じ段落', '違う段落', '以上'])
})

test('a file not kept is not written: the press answers so and the file is as it was', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  // The backup folder cannot be made (a file in its place).
  fs.writeFileSync(path.join(w.root, '.backups'), 'not a folder')
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'not-kept' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT)
  // Fixed, the same card can still be pressed.
  fs.rmSync(path.join(w.root, '.backups'))
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'done' })
})

test('the member\'s work since the proposal is never overwritten; undo after a later change does not run', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const id = (p as { card: ParagraphProposalCardRef }).card.id
  fs.writeFileSync(w.file, TEXT + '本人が足した段落\n')
  assert.deepEqual(await w.rewrites.apply('c1', id), { kind: 'changed' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT + '本人が足した段落\n')
  assert.deepEqual(w.kept(), [])

  fs.writeFileSync(w.file, TEXT)
  const q = await w.propose(1, '書き換えた段落')
  const id2 = (q as { card: ParagraphProposalCardRef }).card.id
  assert.deepEqual(await w.rewrites.apply('c1', id2), { kind: 'done' })
  const after = fs.readFileSync(w.file, 'utf8')
  fs.writeFileSync(w.file, after + '本人の追記\n')
  assert.deepEqual(await w.rewrites.undo('c1', id2), { kind: 'changed' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), after + '本人の追記\n')
})

test('only a file the step made for the record, read as the screen reads it; the new words one paragraph', async t => {
  const w = world(['営業部/.personal/ほかの.md']); t.after(w.done)
  assert.deepEqual(await w.propose(1, '書き換えた段落'), { ok: false, code: 'NOT_MADE' })
  w.list([DOC])
  assert.deepEqual(await w.propose(1, '一つ目\n\n二つ目'), { ok: false, code: 'NOT_ONE_PARAGRAPH', paragraphId: w.para(1).id })
  assert.deepEqual(await w.propose(1, '導入の効果は月20時間です。\n根拠は下のとおり。'), { ok: false, code: 'SAME', paragraphId: w.para(1).id })
  const p = await w.propose(1, '書き換えた段落')
  // Off the record's list by the time of the press (the やること closed, the folder no longer readable): nothing written.
  w.list([])
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'gone' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT)
  // Another company's press, or a card the app does not hold: nothing.
  w.list([DOC])
  assert.deepEqual(await w.rewrites.apply('c2', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'gone' })
  assert.deepEqual(await w.rewrites.apply('c1', 'card-unknown'), { kind: 'gone' })
  // A file with other line ends is not rewritten from here (its bytes could not be kept as they are).
  fs.writeFileSync(w.file, TEXT.replace(/\n/g, '\r\n'))
  const crlf = await w.rewrites.read('c1', REC, DOC) as { version: string; paragraphs: Array<{ id: string }> }
  assert.deepEqual(await w.rewrites.propose('c1', { conversationId: null, recordId: REC, path: DOC, version: crlf.version, changes: [{ paragraphId: crlf.paragraphs[1].id, text: 'x' }] }), { ok: false, code: 'CANNOT' })
})

function access(memberTurn: boolean): RecordTurnAccess {
  return { scope: 'act', memberTurn, async call() { return {} }, async close() {} }
}

test('the AI\'s tools: only in a turn the member started; the proposal becomes the app\'s card and the AI is told nothing changed', async t => {
  const w = world(); t.after(w.done)
  const cards: Array<{ type: string; data: unknown }> = []
  const provider = paragraphProposalProvider('c1', w.rewrites, { conversationId: 'conv-1', onAppCard: part => { cards.push(part as { type: string; data: unknown }) } })
  assert.equal(await provider(access(false)), null)
  const tools = await provider(access(true))
  assert.ok(tools)
  const listed = JSON.parse(await tools.execute('records_made_documents', { recordId: REC })) as { files: string[] }
  assert.deepEqual(listed.files, [DOC])
  const doc = JSON.parse(await tools.execute('records_made_documents', { recordId: REC, path: DOC })) as { version: string; paragraphs: Array<{ id: string; text: string }> }
  const answer = JSON.parse(await tools.execute('records_propose_paragraph', { recordId: REC, path: DOC, version: doc.version, changes: [{ paragraphId: doc.paragraphs[4].id, text: '以上です。' }, { paragraphId: doc.paragraphs[1].id, text: '導入の効果は月30時間です。' }] })) as { proposed?: boolean }
  assert.equal(answer.proposed, true)
  assert.equal(cards.length, 1, 'one card for every paragraph of the document')
  assert.equal((cards[0].data as ParagraphProposalCardRef).changes.length, 2)
  assert.equal(cards[0].type, PARAGRAPH_PROPOSAL_PART_TYPE)
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT, 'the AI\'s tool writes nothing')
})

test('a save that lands between the last check and the replace stays: nothing of the member\'s is lost', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  // The member's editor saves right while the new file is being prepared (after every check).
  w.whileNaming(() => { fs.writeFileSync(w.file, TEXT + '本人がいま保存した段落\n') })
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'changed' })
  w.whileNaming(null)
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT + '本人がいま保存した段落\n')
  assert.deepEqual(fs.readdirSync(path.dirname(w.file)), ['提案書.md'], 'no file of ours left beside it')
})

test('a card is pressed only by the member it was made for; a company folder known through a link still works', async t => {
  const w = world([DOC], true); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const id = (p as { card: ParagraphProposalCardRef }).card.id
  w.as('u-other')
  assert.deepEqual(await w.rewrites.apply('c1', id), { kind: 'gone' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT)
  w.as('u-sato')
  assert.deepEqual(await w.rewrites.apply('c1', id), { kind: 'done' })
  assert.deepEqual(w.kept(), [TEXT])
  // Undo needs the file on the record's list now too.
  w.list([])
  assert.deepEqual(await w.rewrites.undo('c1', id), { kind: 'gone' })
})

test('the made files are read with the member\'s session; any other answer is none (nothing to propose or rewrite)', async () => {
  const { createMadeFilesReader } = await import('../electron/features/plugin-steps/ipc')
  const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status })
  const read = (f: () => Promise<Response>) => createMadeFilesReader({ baseUrl: () => 'http://acb.test', cookies: () => ['s=1'], fetch: f as typeof fetch })('c1', REC)
  assert.deepEqual(await read(answer(200, { success: true, data: { files: [{ path: DOC }, { nope: 1 }] } })), [DOC])
  assert.equal(await read(answer(404, { success: false })), null)
  assert.equal(await read(answer(200, { success: true, data: {} })), null)
})

test('an editor that had the file open and writes to it during the swap: what it wrote is kept in the backup history', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const fd = fs.openSync(w.file, 'r+')
  t.after(() => { try { fs.closeSync(fd) } catch { /* closed below */ } })
  w.afterAside(() => { fs.writeSync(fd, Buffer.from(TEXT + '開いたままのエディタの保存\n'), 0, undefined, 0) })
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'done' })
  assert.deepEqual([...w.kept()].sort(), [TEXT, TEXT + '開いたままのエディタの保存\n'].sort(), 'the late write is in the backup history')
  // Windows keeps the name of a file another app still holds, until that app closes it.
  const beside = () => fs.readdirSync(path.dirname(w.file)).filter(name => name !== '提案書.md')
  t.diagnostic(`beside the document while it is held: ${beside().length}`)
  assert.ok(beside().every(isTempSaveFile), 'whatever is still there is a name sync never shares')
  fs.closeSync(fd)
  t.diagnostic(`once it is closed: ${beside().length}`)
  await w.rewrites.read('c1', REC, DOC)
  assert.deepEqual(beside(), [])
})

/** The PC lets go of no file beside the document for the length of `run` (Windows, while another app holds it). */
async function withBesideHeld<T>(run: () => Promise<T>): Promise<T> {
  const rm = fs.promises.rm
  fs.promises.rm = (async (target: fs.PathLike, options?: fs.RmOptions) => {
    if (isTempSaveFile(String(target))) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    return rm(target, options)
  }) as typeof fs.promises.rm
  try { return await run() } finally { fs.promises.rm = rm }
}

test('a file beside the document the PC does not let go: the press still says done, and the next look at the document takes it away', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const id = (p as { card: ParagraphProposalCardRef }).card.id
  assert.deepEqual(await withBesideHeld(() => w.rewrites.apply('c1', id)), { kind: 'done' })
  const beside = () => fs.readdirSync(path.dirname(w.file)).filter(name => name !== '提案書.md')
  assert.equal(beside().length, 2)
  assert.ok(beside().every(isTempSaveFile), 'names sync never shares')
  // Something else of the member's with a name much like ours is not ours to take.
  const theirs = ['.提案書.md.acb-tmp-old-a.b', '.別の書.md.acb-tmp-old-x1', '.提案書.md.acb-tmp-k3x9']
  for (const name of theirs) fs.writeFileSync(path.join(path.dirname(w.file), name), 'x')
  assert.deepEqual(await w.rewrites.undo('c1', id), { kind: 'undone' })
  assert.deepEqual(beside().sort(), [...theirs].sort())
})

test('a file left beside the document whose words are nowhere else goes to the backup history before it goes; not kept, it stays', async t => {
  const w = world(); t.after(w.done)
  const left = path.join(path.dirname(w.file), '.提案書.md.acb-tmp-old-x1')
  fs.writeFileSync(left, 'ここにしかない言葉\n')
  fs.writeFileSync(path.join(w.root, '.backups'), 'not a folder')
  await w.rewrites.read('c1', REC, DOC)
  assert.equal(fs.readFileSync(left, 'utf8'), 'ここにしかない言葉\n')
  fs.rmSync(path.join(w.root, '.backups'))
  await w.rewrites.read('c1', REC, DOC)
  assert.equal(fs.existsSync(left), false)
  assert.deepEqual(w.kept(), ['ここにしかない言葉\n'])
})

test('a file beside the document that stays held is kept in the backup history once, however often the document is read', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const left = path.join(path.dirname(w.file), '.提案書.md.acb-tmp-old-x1')
  await withBesideHeld(async () => {
    // What the press itself moved aside is in the history already.
    assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'done' })
    fs.rmSync(path.join(path.dirname(w.file), fs.readdirSync(path.dirname(w.file)).find(n => n.startsWith('.提案書.md.acb-tmp-new-'))!))
    for (let i = 0; i < 3; i++) assert.ok(await w.rewrites.read('c1', REC, DOC))
    assert.deepEqual(w.kept(), [TEXT])
    // Words from an earlier run of the app: kept once, two reads at the same moment too; written to again, once more.
    fs.writeFileSync(left, 'ここにしかない言葉\n')
    await Promise.all([w.rewrites.read('c1', REC, DOC), w.rewrites.read('c1', REC, DOC)])
    await w.rewrites.read('c1', REC, DOC)
    assert.deepEqual(w.kept().sort(), [TEXT, 'ここにしかない言葉\n'].sort())
    fs.writeFileSync(left, '書き足した言葉\n')
    for (let i = 0; i < 2; i++) await w.rewrites.read('c1', REC, DOC)
    assert.deepEqual(w.kept().sort(), [TEXT, 'ここにしかない言葉\n', '書き足した言葉\n'].sort())
  })
})

test('the document put back after a save in between: what was moved aside is not taken for kept, and goes to the history once the document changed', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const rename = fs.promises.rename
  fs.promises.rename = async (from, to) => { fs.writeFileSync(from, '間に入った保存\n'); return rename(from, to) }
  try {
    assert.deepEqual(await withBesideHeld(() => w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id)), { kind: 'changed' })
  } finally { fs.promises.rename = rename }
  // Another app replaces the document by a new file, as editors save.
  fs.writeFileSync(w.file + '.x', 'そのあとの保存\n')
  fs.renameSync(w.file + '.x', w.file)
  await w.rewrites.read('c1', REC, DOC)
  assert.deepEqual(w.kept().sort(), [TEXT, '間に入った保存\n'].sort())
  assert.deepEqual(fs.readdirSync(path.dirname(w.file)), ['提案書.md'])
})

test('the new text\'s own name the PC is busy with for a moment is taken away in the press; left for longer, a screen\'s read takes it and reads the document', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const rm = fs.promises.rm
  let busy = 2
  fs.promises.rm = (async (target: fs.PathLike, options?: fs.RmOptions) => {
    if (String(target).includes('.acb-tmp-new-') && busy-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    return rm(target, options)
  }) as typeof fs.promises.rm
  try {
    assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'done' })
  } finally { fs.promises.rm = rm }
  assert.deepEqual(fs.readdirSync(path.dirname(w.file)), ['提案書.md'])
  fs.linkSync(w.file, path.join(path.dirname(w.file), '.提案書.md.acb-tmp-new-x1'))
  const docs = createPluginDocuments({ door: async () => ({ ok: true, data: { files: [{ path: DOC }] } }), rootOf: async () => w.root, tidy: w.rewrites.tidy })
  assert.equal((await docs.read('c1', { id: 'p', version: '0.1.0' }, { recordId: REC, path: DOC })).ok, true)
  assert.deepEqual(fs.readdirSync(path.dirname(w.file)), ['提案書.md'])
})

test('nothing is taken away beside a file that is not one of these documents', async t => {
  const shared = '営業部/提案書/提案書.md'
  const w = world([shared]); t.after(w.done)
  const dir = path.join(w.root, '営業部', '提案書')
  fs.mkdirSync(dir, { recursive: true })
  for (const name of ['提案書.md', '.提案書.md.acb-tmp-old-x1', '.提案書.md.acb-tmp-new-x1']) fs.writeFileSync(path.join(dir, name), name)
  assert.equal(await w.rewrites.read('c1', REC, shared), null)
  assert.equal(fs.readdirSync(dir).length, 3)
  assert.deepEqual(w.kept(), [])
})

test('the document read while a press is at work: what that press has beside it is left alone', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const rename = fs.promises.rename
  fs.promises.rename = async (from, to) => { await w.rewrites.read('c1', REC, DOC); return rename(from, to) }
  try {
    assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'done' })
  } finally { fs.promises.rename = rename }
})

test('on Windows, a file beside the document held by another app stays while it is held and goes once it is closed', { skip: process.platform !== 'win32' && 'how Windows holds a file' }, async t => {
  const w = world(); t.after(w.done)
  const left = path.join(path.dirname(w.file), '.提案書.md.acb-tmp-old-x1')
  fs.writeFileSync(left, TEXT)
  // Open for reading, letting others read only, as many Windows apps open a document.
  const holder = spawn('powershell', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Read'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()"], { env: { ...process.env, HELD: left }, stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(holder, 'exit')
  t.after(() => { holder.kill() })
  await once(holder.stdout, 'data')
  assert.ok(await w.rewrites.read('c1', REC, DOC), 'the document is read all the same')
  assert.equal(fs.existsSync(left), true)
  holder.stdin.end('\n')
  await closed
  await w.rewrites.read('c1', REC, DOC)
  assert.equal(fs.existsSync(left), false)
})

test('the app ended halfway, the document only in the file beside it: that file is never taken away', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const left = path.join(path.dirname(w.file), '.提案書.md.acb-tmp-old-x1')
  fs.renameSync(w.file, left)
  assert.equal(await w.rewrites.read('c1', REC, DOC), null)
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'gone' })
  assert.equal(fs.readFileSync(left, 'utf8'), TEXT)
})

test('a disk that makes no second name for a file: the document is back as it was, and nothing says done', async t => {
  const w = world(); t.after(w.done)
  const p = await w.propose(1, '書き換えた段落')
  const { link, copyFile } = fs.promises
  fs.promises.link = async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) }
  // An editor that still holds the one moved aside saves right after the copy.
  fs.promises.copyFile = async (from, to, mode) => { await copyFile(from, to, mode); fs.writeFileSync(from, TEXT + '遅れた保存\n') }
  try {
    assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'failed' })
  } finally { Object.assign(fs.promises, { link, copyFile }) }
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT)
  assert.ok(w.kept().includes(TEXT + '遅れた保存\n'), 'the late save is in the backup history')
  assert.deepEqual(fs.readdirSync(path.dirname(w.file)), ['提案書.md'])
})

test('several paragraphs of a document are one card and one press: every one rewritten, all else byte for byte, one version kept', async t => {
  const w = world(); t.after(w.done)
  // Given out of order: the card shows them in the document's order.
  const p = await w.proposeAll([[4, '以上です'], [1, '導入の効果は月30時間です。'], [3, '違う段落']])
  const card = (p as { card: ParagraphProposalCardRef }).card
  assert.deepEqual(card.changes.map(c => c.after), ['導入の効果は月30時間です。', '違う段落', '以上です'])
  assert.deepEqual(await w.rewrites.apply('c1', card.id), { kind: 'done' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), '# 架空商事さま ご提案  \n\n導入の効果は月30時間です。\n\n\n\n同じ段落\n\n違う段落\n\n以上です\n')
  assert.deepEqual(w.kept(), [TEXT])
  assert.deepEqual(await w.rewrites.undo('c1', card.id), { kind: 'undone' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), TEXT)
})

test('one change that cannot be made proposes none; a save after the proposal leaves every paragraph as the member has it', async t => {
  const w = world(); t.after(w.done)
  const at = (id: string, text: string) => ({ paragraphId: id, text })
  const ask = (changes: Array<{ paragraphId: string; text: string }>) => w.rewrites.propose('c1', { conversationId: null, recordId: REC, path: DOC, version: documentVersion(TEXT), changes })
  const [one, two] = [w.para(1).id, w.para(2).id]
  assert.deepEqual(await ask([at(one, '書き換えた段落'), at('no-such', '別の段落')]), { ok: false, code: 'NO_PARAGRAPH', paragraphId: 'no-such' })
  assert.deepEqual(await ask([at(one, '書き換えた段落'), at(one, '別の段落')]), { ok: false, code: 'TWICE', paragraphId: one })
  assert.deepEqual(await ask([]), { ok: false, code: 'TOO_MANY' })
  const p = await ask([at(one, '書き換えた段落'), at(two, '別の段落')])
  // The member rewrote one of the two meanwhile: neither is touched.
  const theirs = TEXT.replace('月20時間', '月25時間')
  fs.writeFileSync(w.file, theirs)
  assert.deepEqual(await w.rewrites.apply('c1', (p as { card: ParagraphProposalCardRef }).card.id), { kind: 'changed' })
  assert.equal(fs.readFileSync(w.file, 'utf8'), theirs)
  assert.deepEqual(w.kept(), [])
})

test('a card stored with one paragraph beside its name still reads; one with a change that does not read is not drawn', () => {
  const base = { id: 'x', companyId: 'c1', conversationId: null, fileName: '提案書.md', at: '2026-12-24T00:00:00.000Z' }
  assert.deepEqual(readParagraphProposalCard({ ...base, before: '前', after: '後' })?.changes, [{ before: '前', after: '後' }])
  assert.equal(readParagraphProposalCard({ ...base, changes: [{ before: '前', after: '後' }, { before: '前' }] }), undefined)
  assert.equal(readParagraphProposalCard({ ...base, changes: [] }), undefined)
})

test('an HTML document\'s marks are left out only while they are the same and the words still differ', () => {
  const row = (n: string) => `<tr>\n<td>回数</td><td>${n}</td>\n</tr>`
  assert.deepEqual(shownChange('提案書.html', { before: row('全4回'), after: row('全3回') }), { before: '回数 全4回', after: '回数 全3回' })
  const link = { before: '<a href="https://a.example">資料1</a>', after: '<a href="https://b.example">資料2</a>' }
  assert.deepEqual(shownChange('提案書.html', link), link, 'a changed link is shown as it is')
  const moved = { before: '<b>80</b>万円', after: '<b>80 </b>万円' }
  assert.deepEqual(shownChange('提案書.html', moved), moved, 'a change the words alone do not show is shown as it is')
  const struck = { before: '価格 <s>120万円</s> 100万円 です', after: '価格 120万円 <s>90万円</s> です' }
  assert.deepEqual(shownChange('提案書.html', struck), struck, 'a mark now on other words is shown as it is')
  const note = { before: '<b>a</b>', after: '<b>b</b>' }
  assert.deepEqual(shownChange('提案書.md', note), note)
})

test('what differs is marked, an amount or a date with its unit; nothing of either text is left out', () => {
  const c = { before: '研修は全4回、金額は132万円、部長会は1月25日です。', after: '研修は全3回、金額は120万円（税抜）、部長会は1月15日です。' }
  const m = markedChange(c)
  const changed = (ps: Array<{ text: string; changed: boolean }>) => ps.filter(p => p.changed).map(p => p.text)
  assert.deepEqual(changed(m.before), ['4回', '132万円', '25日'])
  assert.deepEqual(changed(m.after), ['3回', '120万円（税抜）', '15日'])
  assert.equal(m.before.map(p => p.text).join(''), c.before)
  assert.equal(m.after.map(p => p.text).join(''), c.after)
  // Too long to compare word by word: the whole middle is marked, never taken for the same.
  const long = { before: 'あ1'.repeat(1500), after: 'い2'.repeat(1500) }
  assert.deepEqual(changed(markedChange(long).after), [long.after])
})
