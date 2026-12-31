// A run of a business plugin's program (shared/core/plugin-program-declaration.ts) for the member's AI: main reads the
// files the AI named (company-file.ts, and only what the member may read now), runs the plugin's verified file in a
// closed process (program-process.ts) and keeps what comes back under `.personal/`. No content and no path goes to the
// server. All or nothing: a refusal writes nothing.
//
// Where the files made go: `<base>/.personal/作ったファイル/<mark of their content>/<name>`. `<base>` is the private folder
// holding a file that went in (so what was restricted stays where only its readers look, and later cards say it is
// private; two private folders: refused), else the first file's department. A whole run appears at once (made beside,
// then renamed), never over anything; the same run again finds it there.

import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PROGRAM_LIMITS } from '../../../../shared/core/plugin-program-declaration'
import { ATTACH_LIMITS, attachFileName } from '../../../../shared/core/attach-limits'
import { diskKey, normalizeRepoPath, pathKey } from '../../../../shared/core/paths'
import { insideDeliverableFolder } from '../../../../shared/core/plugin-step-runs'
import type { ProgramInput } from '../../../../shared/core/plugin-program-run'
import type { PluginAiProgram } from '../../../../shared/types/plugins'
import { readCompanyFile, type CompanyFileRefusal } from '../../company-file'
import { isKeptRef, joinedOrigin, type KeptOrigin, type KeptReader } from '../../../shared/browser-kept'
import { linkOnTheWay } from '../../file-guards'
import { checkDeliverableFolder, type WriteArea } from '../../write-guard'
import { deepestPrivateFolder } from '../../private-origin'
import { notDownloadedFolderFor } from '../../sync/not-downloaded'
import { readVerifiedFile } from '../../verified-files'
import type { ProgramRunner } from './program-process'

export const PROGRAM_OUTPUT_FOLDER = '作ったファイル'

export interface PluginProgramsDeps {
  /** The plugin's file of the package of `version` kept for this company, verified; null: not to be run. */
  source: (companyId: string, plugin: { id: string; version: string }, file: string) => Promise<string | null>
  /** The private folders the member reads now (company paths); null: it could not be asked. */
  privateFolders: (companyId: string) => Promise<readonly string[] | null>
  run: ProgramRunner
  /**
   * Where this consultation may write when it is a step's (write-guard.ts `writeArea`; a string: its deliverable folder);
   * null: an ordinary one. What a program makes is held to it like any other write.
   */
  writeArea: (companyId: string, conversationId: string) => Promise<string | WriteArea | null>
  /**
   * Null: a person is in this consultation. Else nobody is (words from outside may be steering the AI), and these are
   * the files linked to its record: with what is in the step's deliverable folder, all a program may be handed.
   */
  unattendedFiles: (conversationId: string) => readonly string[] | null
  /**
   * Files the app kept where no AI can open them (shared/browser-kept.ts): read by their reference, and what a program
   * makes of them is kept the same way. Absent: a reference names nothing.
   */
  kept?: {
    read: (companyId: string, ref: string, maxBytes: number) => ReturnType<KeptReader>
    keep: (companyId: string, file: { origin: KeptOrigin; ending: string; read(): Iterable<Uint8Array> }) => Promise<{ ref: string } | null>
  }
}

export interface ProgramCall {
  companyId: string
  conversationId: string
  companyRoot: string | null
  pluginId: string
  /** The plugin's display name, said on a send's card under what its program made. */
  pluginLabel: string
  program: PluginAiProgram
  input: Record<string, unknown>
  /** A file of a private folder is about to be read into this conversation's run (private-read-guard.ts). */
  onPrivateRead: (folder: string) => void
  onFileMade?: (companyPath: string) => void
  signal?: AbortSignal
}

/** `note` / `programSaid` are the plugin program's own words: whoever hands them to an AI marks them as outside text. */
export type ProgramAnswer = { outcome: 'made'; files: string[]; note: string | null } | { outcome: 'refused'; error: string; programSaid?: string }

const refused = (error: string): { outcome: 'refused'; error: string } => ({ outcome: 'refused', error: `${error}何も作っていません。` })

const UNREADABLE: Record<CompanyFileRefusal | 'no-origin', string> = {
  place: 'そのファイルは使えません。', 'not-downloaded': 'このPCに取り込んでいないフォルダのファイルです。', 'not-file': 'ファイルが見つかりません。',
  'too-large': 'ファイルが大きすぎます（1つ 10 MB まで）。', moved: 'ファイルを読めませんでした。',
  'no-origin': 'どこから受け取ったかの記録がないファイルは使えません（アプリを新しくする前に受け取った物など）。サイトからもう一度受け取ってください。',
}

/** The deepest folder below the company folder on the way to `folder` that is a checkout of its own, or null. */
function nestedCheckout(root: string, folder: string): string | null {
  const segs = folder === '' ? [] : folder.split('/')
  for (let i = segs.length; i > 0; i--) {
    if (fs.existsSync(path.join(root, ...segs.slice(0, i), '.git'))) return segs.slice(0, i).join('/')
  }
  return null
}

export function createPluginPrograms(deps: PluginProgramsDeps) {
  /** Whether a run with nobody there may hand `rel` to a program. */
  function ofTheRun(rel: string, linked: readonly string[], area: string | WriteArea | null): boolean {
    return linked.some(l => pathKey(l) === pathKey(rel)) || (typeof area === 'string' && insideDeliverableFolder(rel, area))
  }

  async function gather(call: ProgramCall, root: string, area: string | WriteArea | null): Promise<{ input: ProgramInput; base: string; origins: KeptOrigin[]; companyNames: string[] } | { error: string }> {
    const values: ProgramInput['values'] = {}
    const files: ProgramInput['files'] = {}
    let privates: readonly string[] | null | undefined
    const restricted = new Set<string>()
    let firstFolder: string | null = null
    let count = 0
    let total = 0
    const origins: KeptOrigin[] = []
    const companyNames: string[] = []
    for (const spec of call.program.inputs) {
      const given = call.input[spec.name]
      if (spec.kind !== 'files') { values[spec.name] = typeof given === 'string' || typeof given === 'number' || typeof given === 'boolean' ? given : null; continue }
      files[spec.name] = []
      for (const [i, asked] of (Array.isArray(given) ? given : []).entries()) {
        const at = `${i + 1} 番目の`
        if (++count > PROGRAM_LIMITS.inFiles) return { error: `ファイルは ${PROGRAM_LIMITS.inFiles} 個までです。` }
        if (typeof asked !== 'string') return { error: `${at}${UNREADABLE.place}` }
        if (isKeptRef(asked)) {
          if (deps.unattendedFiles(call.conversationId) !== null) return { error: `${at}ファイルは、人がいない回では使えません。` }
          const own = await deps.kept?.read(call.companyId, asked, ATTACH_LIMITS.fileBytes) ?? 'not-file'
          if (typeof own === 'string') return { error: `${at}${UNREADABLE[own]}` }
          total += own.bytes.length
          if (total > PROGRAM_LIMITS.inBytes) return { error: `ファイルが合わせて ${PROGRAM_LIMITS.inBytes / 1024 / 1024} MB を超えます。` }
          origins.push(own.origin)
          files[spec.name].push({ name: own.origin.name ?? own.stored, data: own.bytes })
          continue
        }
        privates ??= await deps.privateFolders(call.companyId).catch(() => null)
        if (privates === null) return { error: '見られるフォルダを確かめられませんでした。つながってから、もう一度お試しください。' }
        const listed = privates.map(p => ({ path: p }))
        // One spelling for the check of who may read and for the read (`\` is a separator too).
        const rel = normalizeRepoPath(asked)
        if (rel === null) return { error: `${at}${UNREADABLE.place}` }
        const linked = deps.unattendedFiles(call.conversationId)
        if (linked !== null && !ofTheRun(rel, linked, area)) return { error: `${at}ファイルは、人がいない回では使えません（使えるのは、その記録につながったファイルと、手順の保存先フォルダのファイルです）。` }
        const folderAsked = rel.split('/').slice(0, -1).join('/')
        // Who may read it is settled before a byte is read: a checkout of its own the server does not list for this member
        // (a private folder taken away, still on this PC) is not read.
        const own = nestedCheckout(root, folderAsked)
        if (own !== null && !privates.some(p => pathKey(p) === pathKey(own))) return { error: `${at}ファイルは、いまは使えないフォルダにあります。` }
        const got = await readCompanyFile(root, rel, ATTACH_LIMITS.fileBytes)
        if (typeof got === 'string') return { error: `${at}${UNREADABLE[got]}` }
        total += got.bytes.length
        if (total > PROGRAM_LIMITS.inBytes) return { error: `ファイルが合わせて ${PROGRAM_LIMITS.inBytes / 1024 / 1024} MB を超えます。` }
        const held = deepestPrivateFolder(got.folder, listed)
        if (held) { restricted.add(held.path); call.onPrivateRead(held.path) }
        firstFolder ??= got.folder
        companyNames.push(attachFileName(got.name))
        files[spec.name].push({ name: got.name, data: got.bytes })
      }
    }
    if (restricted.size > 1) return { error: '見られる人が違うフォルダのファイルは、まとめて使えません。' }
    // Kept files have no folder that says who may read them: nothing of a private folder goes into one.
    if (origins.length > 0 && restricted.size > 0) return { error: '非公開フォルダのファイルと、受け取ったファイルは、まとめて使えません。' }
    const top = firstFolder?.split('/')[0] ?? ''
    // A file at the top of the company folder or in its own `.personal/`: the company folder's `.personal/`.
    return { input: { values, files }, base: [...restricted][0] ?? (top === '.personal' ? '' : top), origins, companyNames }
  }

  /** Whether the folder of an earlier run holds exactly these files. */
  async function same(dir: string, made: ReadonlyArray<{ name: string; bytes: Uint8Array }>): Promise<boolean> {
    try {
      if ((await fs.promises.readdir(dir)).length !== made.length) return false
      for (const f of made) if (!(await readVerifiedFile(path.join(dir, f.name))).equals(f.bytes)) return false
      return true
    } catch {
      return false
    }
  }

  async function publish(root: string, base: string, made: ReadonlyArray<{ name: string; bytes: Uint8Array }>, area: string | WriteArea | null): Promise<string[] | 'area' | null> {
    if (new Set(made.map(f => diskKey(f.name))).size !== made.length) return null
    const mark = createHash('sha256')
    for (const f of made) mark.update(`${f.name}\0${f.bytes.length}\0`).update(f.bytes)
    const writeArea: WriteArea | null = typeof area === 'string' ? { folder: area } : area
    // A step's consultation writes in its deliverable folder, under the same base.
    const deliverable = writeArea && 'folder' in writeArea ? [writeArea.folder] : []
    const parent = [...(base === '' ? [] : base.split('/')), '.personal', ...deliverable, PROGRAM_OUTPUT_FOLDER]
    const rel = [...parent, mark.digest('hex').slice(0, 12)].join('/')
    const dir = path.join(root, ...rel.split('/'))
    const paths = made.map(f => `${rel}/${f.name}`)
    // The one judgement of a step's writes (write-guard.ts): refused here as an ordinary write there would be.
    if (writeArea && paths.some(p => checkDeliverableFolder({ root, writeArea } as Parameters<typeof checkDeliverableFolder>[0], path.join(root, ...p.split('/'))).deny)) return 'area'
    // No link on the way (one into a shared folder would be synced): before anything is made, and once it is there.
    if (notDownloadedFolderFor(dir) !== null || await linkOnTheWay(root, rel)) return null
    await fs.promises.mkdir(path.join(root, ...parent), { recursive: true })
    if (await linkOnTheWay(root, rel)) return null
    if (fs.existsSync(dir)) return await same(dir, made) ? paths : null
    const stage = path.join(root, ...parent, `.tmp-${randomBytes(6).toString('hex')}`)
    try {
      await fs.promises.mkdir(stage)
      for (const f of made) await fs.promises.writeFile(path.join(stage, f.name), f.bytes, { flag: 'wx' })
      await fs.promises.rename(stage, dir)
      return paths
    } finally {
      await fs.promises.rm(stage, { recursive: true, force: true })
    }
  }

  return async function runPluginProgram(call: ProgramCall): Promise<ProgramAnswer> {
    const root = call.companyRoot
    if (root === null) return refused('会社のフォルダがこのPCにありません。')
    const source = await deps.source(call.companyId, { id: call.pluginId, version: call.program.version }, call.program.file)
    if (source === null) return refused('このプラグインのプログラムは、いまは使えません。')
    // Not knowable: nothing is run (a step's consultation would otherwise write anywhere).
    const area = await deps.writeArea(call.companyId, call.conversationId).then(a => ({ a }), () => null)
    if (area === null) return refused('保存できる場所を確かめられませんでした。')
    const got = await gather(call, root, area.a)
    if ('error' in got) return refused(got.error)
    const ran = await deps.run(source, got.input, call.signal)
    if (!ran.ok) {
      if (ran.reason === 'timeout') return refused('時間がかかりすぎたので止めました。ファイルを分けてください。')
      if (ran.reason === 'memory') return refused('ファイルが大きすぎて処理できませんでした。分けてください。')
      return { ...refused('プラグインのプログラムが止まりました。'), ...(ran.message && got.origins.length === 0 ? { programSaid: ran.message } : {}) }
    }
    if (call.signal?.aborted) return refused('止めました。')
    if (got.origins.length > 0) {
      // Made of files no AI may open: kept the same way, and nothing of the program's own words (they could carry them).
      const refs: string[] = []
      for (const f of ran.files) {
        const put = await deps.kept!.keep(call.companyId, {
          origin: { ...joinedOrigin(got.origins, got.companyNames), madeBy: { plugin: call.pluginId, label: call.pluginLabel, version: call.program.version }, name: f.name },
          ending: path.extname(f.name).slice(1).toLowerCase(), read: () => [f.bytes],
        })
        if (!put) return refused('ファイルを置けませんでした。')
        refs.push(put.ref)
      }
      return { outcome: 'made', files: refs, note: null }
    }
    const made = await publish(root, got.base, ran.files, area.a).catch(() => null)
    if (made === 'area') return refused('この手順で保存できる場所の外になるため、作れません。')
    if (made === null) return refused('ファイルを置けませんでした。')
    for (const p of made) call.onFileMade?.(p)
    return { outcome: 'made', files: made, note: ran.note }
  }
}

export type RunPluginProgram = ReturnType<typeof createPluginPrograms>
