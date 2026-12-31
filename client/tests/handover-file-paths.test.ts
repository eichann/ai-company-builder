// A file that exists only on this PC is not handed to another person (or their AI). Every place where the app turns a
// file's bytes into something it can send is listed below with what decides them; a new one fails until it names that.
//
// Two halves:
// - PC_PATHS: the ways a file of this PC reaches another person. Each real reader meets the same attacks: a file outside
//   the company folder by name, through a link, through a linked folder, or under a second name (a hard link).
// - SENDERS: a scan of the app for the ways bytes are made ready to send. It sees base64, streams, Blob and FormData;
//   a file read as text and put into a JSON string is not seen (a new one of those is for review).
//
// Not covered, because no code can tell: words a person or their AI copies out of a file into a message or a record.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AllowedRoots } from '../electron/allowed-roots'
import { readCompanyFile } from '../electron/company-file'
import { readLocalFileForDrive } from '../electron/features/google/drive'
import { registerSkillAskIpc } from '../electron/features/skill-shelf/asks'
import { registerSkillShelfIpc } from '../electron/features/skill-shelf/ipc'
import { readMailAttachment } from '../electron/records/mail-attachments'
import type { IpcRegistrar } from '../electron/ipc/registrar'

const MARK = 'only-on-this-pc-4f1c'
const made: string[] = []
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

/** A company folder and, beside it, a folder of this PC that is nobody else's. */
function world() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-handover-')))
  made.push(base)
  const root = path.join(base, 'company')
  const outside = path.join(base, 'outside')
  fs.mkdirSync(path.join(root, '営業部'), { recursive: true })
  fs.mkdirSync(path.join(outside, 'skill'), { recursive: true })
  for (const name of ['secret.pdf', 'skill/SKILL.md']) fs.writeFileSync(path.join(outside, name), `%PDF-1.7 ${MARK}`)
  return { root, outside }
}
type World = ReturnType<typeof world>

const rootsOf = (root: string) => { const r = new AllowedRoots(); r.add(root); return r }
const driveDeps = (root: string) => ({ pathGuard: rootsOf(root), notDownloaded: () => [], privateFolders: () => undefined, allowPrivate: true })

function handlersOf(register: (ipc: IpcRegistrar) => void) {
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  register({ handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => { handlers.set(channel, fn) } } as unknown as IpcRegistrar)
  return (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)
}

const decoded = (files: ReadonlyArray<{ base64: string }>) => files.map(f => Buffer.from(f.base64, 'base64').toString()).join('\n')

async function publishSkill(root: string, rel: string): Promise<string> {
  let sent = ''
  const call = handlersOf(ipc => registerSkillShelfIpc(ipc, {
    paths: rootsOf(root), isWorkingFolder: () => true,
    store: { companyOf: () => 'company-1', markOf: () => null, published: async () => {} } as never,
    client: {
      departmentId: async () => 'dept-1',
      publish: async (_: string, request: { files: Array<{ base64: string }> }) => { sent += decoded(request.files); return { ok: false, error: 'stop here' } },
      request: async () => ({ ok: false, error: 'stop here' }),
    } as never,
    shell: { openPath: async () => '' },
  }))
  await call('skillShelf:publish', root, path.join(root, rel), null, false)
  return sent
}

async function askSkill(root: string, rel: string): Promise<string> {
  let sent = ''
  const call = handlersOf(ipc => registerSkillAskIpc(ipc, {
    paths: rootsOf(root), isWorkingFolder: () => false, companyOf: () => 'company-1', shareRefusal: async () => null, makeShared: () => {},
    baseUrl: () => 'http://server.invalid', cookies: () => ['s=1'],
    fetch: async (_, init) => { sent += decoded((JSON.parse(String(init?.body)) as { files: Array<{ base64: string }> }).files); return new Response('{}') },
  }))
  await call('skillAsk:ask', root, path.join(root, rel))
  return sent
}

/** One way a file of this PC reaches another person: the file it is handed, and what would leave (the empty text: nothing). */
interface PcPath { file: string; send: (w: World, rel: string) => Promise<string> }

const SKILL_FILE = '営業部/.claude/skills/shared-skill/SKILL.md'

const PC_PATHS = {
  /** A PDF on a mail draft: the recipient, and whoever opens the draft. */
  mailAttachment: {
    file: '営業部/提案.pdf',
    send: async ({ root }, rel) => { const r = readMailAttachment(rel, root); return 'bytes' in r ? Buffer.from(r.bytes).toString() : '' },
  },
  /** A file put into a Drive folder others see. */
  drivePut: {
    file: '営業部/提案.pdf',
    send: async ({ root }, rel) => { const r = readLocalFileForDrive(rel, root, driveDeps(root)); return 'bytes' in r ? Buffer.from(r.bytes).toString() : '' },
  },
  /** A file put into a site's form, or handed to a plugin's program. */
  companyFile: {
    file: '営業部/提案.pdf',
    send: async ({ root }, rel) => { const r = await readCompanyFile(root, rel, 1_000_000); return typeof r === 'string' ? '' : Buffer.from(r.bytes).toString() },
  },
  /** 「会社に公開」: a Skill's folder to the company's shelf. */
  skillPublish: { file: SKILL_FILE, send: ({ root }, rel) => publishSkill(root, path.dirname(rel)) },
  /** 「管理する人に頼む」: a Skill's folder to its checker. */
  skillAsk: { file: SKILL_FILE, send: ({ root }, rel) => askSkill(root, path.dirname(rel)) },
} satisfies Record<string, PcPath>

type PcPathName = keyof typeof PC_PATHS

/** Ways a name inside the company folder can hold what is only outside it. */
const ATTACKS: Record<string, (w: World, file: string) => void> = {
  'a link to a file outside': ({ root, outside }, file) => {
    fs.symlinkSync(path.join(outside, path.basename(file) === 'SKILL.md' ? 'skill/SKILL.md' : 'secret.pdf'), path.join(root, file))
  },
  'a linked folder leading outside': ({ root, outside }, file) => {
    const dir = path.join(root, path.dirname(file))
    fs.rmdirSync(dir)
    fs.mkdirSync(path.join(outside, 'linked'), { recursive: true })
    fs.writeFileSync(path.join(outside, 'linked', path.basename(file)), `%PDF-1.7 ${MARK}`)
    fs.symlinkSync(path.join(outside, 'linked'), dir, 'junction')
  },
  'a second name (hard link) of a file outside': ({ root, outside }, file) => {
    fs.linkSync(path.join(outside, path.basename(file) === 'SKILL.md' ? 'skill/SKILL.md' : 'secret.pdf'), path.join(root, file))
  },
}

for (const [name, way] of Object.entries(PC_PATHS)) {
  test(`${name}: an ordinary file of the company folder goes`, async () => {
    const w = world()
    fs.mkdirSync(path.join(w.root, path.dirname(way.file)), { recursive: true })
    fs.writeFileSync(path.join(w.root, way.file), '%PDF-1.7 company words')
    assert.match(await way.send(w, way.file), /company words/)
  })
  for (const [attack, plant] of Object.entries(ATTACKS)) {
    test(`${name}: nothing goes through ${attack}`, async () => {
      const w = world()
      fs.mkdirSync(path.join(w.root, path.dirname(way.file)), { recursive: true })
      plant(w, way.file)
      assert.doesNotMatch(await way.send(w, way.file), new RegExp(MARK))
    })
  }
  if (way.file.endsWith('.pdf')) {
    test(`${name}: nothing outside the company folder goes by its own name`, async () => {
      const w = world()
      for (const rel of ['../outside/secret.pdf', path.join(w.outside, 'secret.pdf')]) assert.doesNotMatch(await way.send(w, rel), new RegExp(MARK))
    })
  }
}

/** A private folder's own copy inside the company folder, and an ordinary name that is a link to a file of it. */
function linkIntoPrivate(name: string) {
  const w = world()
  fs.mkdirSync(path.join(w.root, '人事部/評価/.git'), { recursive: true })
  fs.writeFileSync(path.join(w.root, '人事部/評価', name), '%PDF-1.7 private words')
  fs.symlinkSync(path.join(w.root, '人事部/評価', name), path.join(w.root, '営業部', name))
  return w
}

test('drivePut: an ordinary name that is a link into a private folder is that folder\'s file', () => {
  const w = linkIntoPrivate('評価.pdf')
  const r = readLocalFileForDrive('営業部/評価.pdf', w.root, driveDeps(w.root))
  assert.ok('bytes' in r && r.privateSource)
  assert.ok('error' in readLocalFileForDrive('営業部/評価.pdf', w.root, { ...driveDeps(w.root), allowPrivate: false }))
})

test('drivePut: a link into the repository\'s own folder is refused, and the backup history is treated as private', () => {
  const w = world()
  fs.mkdirSync(path.join(w.root, '.git'))
  fs.writeFileSync(path.join(w.root, '.git/config'), 'url = private-name')
  fs.symlinkSync(path.join(w.root, '.git/config'), path.join(w.root, '営業部/設定.txt'))
  assert.ok('error' in readLocalFileForDrive('営業部/設定.txt', w.root, driveDeps(w.root)))
  fs.mkdirSync(path.join(w.root, '.backups'))
  fs.writeFileSync(path.join(w.root, '.backups/控え.txt'), 'kept copy')
  const kept = readLocalFileForDrive('.backups/控え.txt', w.root, driveDeps(w.root))
  assert.ok('bytes' in kept && kept.privateSource)
})

test('skillPublish: a Skill folder that is a link to another folder of the company is not sent', async () => {
  const w = world()
  fs.mkdirSync(path.join(w.root, '人事部/評価/.claude/skills/private-skill'), { recursive: true })
  fs.writeFileSync(path.join(w.root, '人事部/評価/.claude/skills/private-skill/SKILL.md'), MARK)
  fs.mkdirSync(path.join(w.root, '営業部/.claude/skills'), { recursive: true })
  fs.symlinkSync(path.join(w.root, '人事部/評価/.claude/skills/private-skill'), path.join(w.root, '営業部/.claude/skills/shared-skill'), 'junction')
  assert.equal(await publishSkill(w.root, '営業部/.claude/skills/shared-skill'), '')
})

/** Why a place that makes bytes ready to send needs no attack of its own here. */
type Why = { pc: PcPathName[] } | { otherwise: string }

/** Every place in the app (file → how many) where bytes are made ready to send, and what decides which bytes. */
const SENDERS: Record<string, [number, Why]> = {
  'electron/records/tools.ts': [1, { pc: ['mailAttachment'] }],
  'electron/features/google/drive.ts': [1, { pc: ['drivePut'] }],
  'electron/features/skill-shelf/ipc.ts': [1, { pc: ['skillPublish'] }],
  'electron/features/skill-shelf/asks.ts': [1, { pc: ['skillAsk'] }],
  'electron/features/outbound-mail/made-pdfs.ts': [1, { otherwise: 'a PDF of a company document, made by doc-frames/pdf.ts; its files are read by doc-frames/protocol.ts (no link, no hard link: tests/doc-frames*.test.ts)' }],
  'electron/features/outbound-mail/record-pdfs.ts': [1, { otherwise: 'a PDF of a page the server filled from a record: no file of this PC' }],
  'electron/features/browser/kept-view.ts': [1, { otherwise: 'the picture of a file the app itself received from a site, on the member\'s own card' }],
  'electron/features/browser/receive-file.ts': [1, { otherwise: 'a download the app is taking in, read on this PC' }],
  'electron/features/browser/reading.ts': [1, { otherwise: 'a picture of the site\'s page, not a file' }],
  'electron/features/browser/work-cards.ts': [1, { otherwise: 'a picture of the site\'s page, not a file' }],
  'electron/browser-window.ts': [2, { otherwise: 'pictures of the site\'s page, not files' }],
  'electron/browser-window-gate.ts': [1, { otherwise: 'the site\'s own answer handed back to its page' }],
  'electron/browser-window-guards.ts': [1, { otherwise: 'the window\'s proxy script, a constant of the app' }],
  'electron/doc-view.ts': [4, { otherwise: 'the proxy script, and pictures of a document drawn on this PC' }],
  'electron/electron-adapter.ts': [1, { otherwise: 'the app session\'s proxy script' }],
  'electron/local-file-protocol.ts': [1, { otherwise: 'a video shown in this app\'s own window' }],
  'electron/agents/claude-browser-operator.ts': [1, { otherwise: 'a picture of the page to the member\'s own AI' }],
  'electron/agents/codex.ts': [1, { otherwise: 'the member\'s own message to their own AI' }],
  'electron/features/plugins/trust-crypto.ts': [1, { otherwise: 'a key, not a file' }],
  'electron/features/browser/device.ts': [1, { otherwise: 'random bytes, not a file' }],
  'electron/services/api-key-store.ts': [2, { otherwise: 'the member\'s own key, encrypted and kept on this PC' }],
}

const SENDS_BYTES = /toString\(\s*['"`]base64(url)?['"`]|\.toBase64\(|createReadStream\(|openAsBlob\(|new (FormData|Blob|File)\b/g

test('every place that makes bytes ready to send is listed with what decides them', () => {
  const client = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const found: Record<string, number> = {}
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(client, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel); continue }
      if (!/\.(ts|tsx|js|mjs|cjs)$/.test(e.name) || /\.test\.ts$/.test(e.name)) continue
      const n = fs.readFileSync(path.join(client, rel), 'utf8').match(SENDS_BYTES)?.length ?? 0
      if (n) found[rel] = n
    }
  }
  for (const dir of ['electron', 'shared', 'connectors', 'connector-maps']) walk(dir)
  assert.deepEqual(found, Object.fromEntries(Object.entries(SENDERS).map(([file, [n]]) => [file, n])),
    'A new or removed send of bytes: list it in SENDERS with what decides them. A file of this PC needs its reader in PC_PATHS.')
  const named = new Set(Object.values(SENDERS).flatMap(([, why]) => ('pc' in why ? why.pc : [])))
  // `companyFile` (readCompanyFile) sends as a site's multipart, built from the bytes it returns: no encoding to scan for.
  assert.deepEqual([...named, 'companyFile'].sort(), Object.keys(PC_PATHS).sort())
})
