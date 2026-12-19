// The private-read mark of a consultation in three states and the one way words move between consultations
// (electron/private-mark.ts; audit F17, #1271, #1285). The decisions, in the owner's words, are the test names; each
// guard was broken once in the PR.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createPrivateMarkBook } from '../electron/private-mark'
import { createPrivateReadState, forgetPrivateReads, hasReadPrivate, privateReadStateFor } from '../electron/private-read-guard'

const kept = (marked: string[]) => ({ read: (_companyId: string, id: string) => ({ marked: marked.includes(id), from: [] }) })
const broken = { read: (): { marked: boolean; from: string[] } => { throw new Error('unreadable') } }
const yes = () => true
const no = () => false

test('印は3つ：読んだ／読んでいない／分からない。どこか1つでも「読んだ」と言えば「読んだ」（この起動の記憶・PC に残した印・とまりの仕上げ）', () => {
  const seen = privateReadStateFor('pm-seen')
  seen.folders.add('経理/給与')
  try {
    const book = createPrivateMarkBook({ kept: kept(['pm-kept']), finishing: (_c, id) => id === 'pm-finishing' })
    assert.equal(book.markOf('co', 'pm-seen', no), 'read', 'this run saw it read one')
    assert.equal(book.markOf('co', 'pm-kept', no), 'read', 'marked in an earlier run: kept on this PC')
    assert.equal(book.markOf('co', 'pm-finishing', no), 'read', 'とまり\'s finishing of consultations that read one')
  } finally { forgetPrivateReads('pm-seen') }
})

test('印の無い相談を「読んでいない」とは言わない：非公開を読める人なら「分からない」。読める非公開が無い人だけ「読んでいない」', () => {
  const clean = privateReadStateFor('pm-clean')
  clean.seeded = true
  try {
    const book = createPrivateMarkBook({ kept: kept([]) })
    assert.equal(book.markOf('co', 'pm-clean', yes), 'unknown', 'seen this run without a mark is still not proof (a reopened consultation\'s seeding is lossy)')
    assert.equal(book.markOf('co', 'pm-never-opened', yes), 'unknown', 'not opened in this run')
    assert.equal(book.markOf('co', null, yes), 'unknown', 'words from a consultation that cannot be named now')
    assert.equal(book.markOf('co', 'pm-never-opened', no), 'not-read', 'a member who reads no private folder cannot have brought one in')
    assert.equal(book.markOf('co', 'pm-never-opened', () => { throw new Error('x') }), 'unknown', 'not knowing what the member reads counts as reading one')
  } finally { forgetPrivateReads('pm-clean') }
})

test('とまりの記録が読めない時は「分からない」（読んだのと同じに扱う）。PC の印が読めない時は、その人が読める非公開で決める', () => {
  const book = createPrivateMarkBook({ kept: broken, finishing: () => { throw new Error('x') } })
  assert.equal(book.markOf('co', 'pm-x', no), 'unknown')
  assert.equal(createPrivateMarkBook({ kept: kept(['pm-x']), finishing: () => { throw new Error('x') } }).markOf('co', 'pm-x', no), 'read', 'the kept mark is read first')
  assert.equal(book.saysRead('co', 'pm-x'), false, 'とまり\'s group keeps only what a source said')
})

test('とまりの仕上げの元になった相談に前の起動で印が付いていれば、開き直した後でも仕上げのまとまりは「読んだ」', () => {
  // Not in this run's memory (the app was opened again), kept on this PC.
  const book = createPrivateMarkBook({ kept: kept(['pm-before-restart']), finishing: () => false })
  assert.equal(book.saysRead('co', 'pm-before-restart'), true)
  assert.equal(book.saysRead('co', 'pm-never-marked'), false)
  const keptOnly = createPrivateMarkBook({ kept: broken })
  assert.equal(keptOnly.markOf('co', 'pm-x', yes), 'unknown')
  assert.equal(keptOnly.markOf('co', 'pm-x', no), 'not-read')
})

test('言葉を相談から相談へ運ぶ道は1つ（moveWords）：運ぶ元が「読んでいない」の時だけ、印を運ばない', () => {
  const book = createPrivateMarkBook({ kept: kept(['pm-kept']) })
  const moved = (from: string | null, may: () => boolean) => {
    const to = createPrivateReadState()
    book.moveWords('co', from, to, may)
    return hasReadPrivate(to)
  }
  assert.equal(moved('pm-kept', no), true, '読んだ → carried')
  assert.equal(moved('pm-other', yes), true, '分からない → carried')
  assert.equal(moved(null, yes), true, 'a source that cannot be named → carried for a reader of private folders')
  assert.equal(moved('pm-other', no), false, '読んでいない → not carried: a member who reads no private folder is never asked')
})

/**
 * Where the mark may be set by hand, and where another consultation's memory is read: a new place that does either fails
 * here. (It cannot see a path that moves words without saying so at all; those report to `moveWords` through
 * `onConsultationRead`, private-carry-paths.test.ts.) Each with its reason; the counts only go down.
 */
const MARKS_BY_HAND: Record<string, { carry: number; readOther: number }> = {
  // moveWords itself.
  'electron/private-mark.ts': { carry: 1, readOther: 0 },
  // The conversation's own mark: とまり's finishing of itself, and its own mark kept on this PC; the tab closing reads its
  // own state to keep a mark not written yet.
  'electron/chat-server.ts': { carry: 2, readOther: 1 },
  // Codex runs a command the member allowed that may read a private folder it does not name: its own read, not words moved.
  'electron/agents/codex.ts': { carry: 3, readOther: 0 },
}

test('印を手で付ける所と、よその相談の記憶を読む所は決まった所だけ。言葉を運ぶ新しい道は moveWords を通す', () => {
  const root = path.resolve(import.meta.dirname, '..')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel) } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) files.push(rel)
    }
  }
  for (const dir of ['electron', 'shared', 'src']) walk(dir)
  const found: Record<string, { carry: number; readOther: number }> = {}
  for (const f of files) {
    if (f === 'electron/private-read-guard.ts') continue
    const text = fs.readFileSync(path.join(root, f), 'utf8')
    const carry = (text.match(/\bcarryPrivateReads\s*\(/g) ?? []).length
    const readOther = (text.match(/\bprivateReadStateIfAny\s*\(/g) ?? []).length
    if (carry || readOther) found[f] = { carry, readOther }
  }
  assert.deepEqual(found, MARKS_BY_HAND)
})
