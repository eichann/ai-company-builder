/**
 * The kit's screen parts, copied into a plugin's `ui/` (the frame reads nothing outside its own package).
 *
 * A copy belongs to the plugin: its writer may change it, and the kit never writes over a changed one unasked. A copy's
 * first line carries the sha256 of everything else in it, so whether it was changed is read from the file itself. `ui/acb-look.css`
 * (the values the parts take) is the writer's from the start: written once, never again.
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(KIT, '..')
const FROM = join(KIT, 'ui-parts')

/** Every screen's three files; `create` copies them and `sync-parts` renews them. */
const BASIC = ['acb-bridge.js', 'acb-parts.css', 'acb-tokens.css']
const LOOK = 'acb-look.css'
const optional = () => readdirSync(join(FROM, 'acb')).filter(f => f.endsWith('.js')).sort()
/** The parts a screen may ask for by name (`sync-parts <version> table`). */
export const partNames = (): string[] => optional().map(f => f.replace(/\.js$/, '')).filter(n => n !== 'base')

/** Windows line ends are the checkout's doing, not the writer's. */
const lf = (text: string) => text.replace(/\r\n/g, '\n')
const sha = (text: string) => createHash('sha256').update(lf(text)).digest('hex')
/** A copy's own sha: of the file as it is without that sha, so its first line counts too. */
const stampOf = (text: string) => sha(lf(text).replace(/^(.*?) sha256:[0-9a-f]{64} \*\/\n/, '$1 */\n'))
const HEADER_RE = /^\/\* acb-kit part: (\S+)(?: (\d+\.\d+\.\d+))?((?: needs)?(?: [a-z.-]+>=\d+\.\d+)*)(?: sha256:([0-9a-f]{64}))? \*\/\n/

export interface PartHeader { name: string; version: string | null; needs: { name: string; atLeast: string }[]; sha: string | null; body: string }
export function readHeader(text: string): PartHeader | null {
  const m = HEADER_RE.exec(lf(text))
  if (!m) return null
  const needs = [...m[3].matchAll(/([a-z.-]+)>=(\d+\.\d+)/g)].map(n => ({ name: n[1], atLeast: n[2] }))
  return { name: m[1], version: m[2] ?? null, needs, sha: m[4] ?? null, body: lf(text).slice(m[0].length) }
}

/** A part's text as the kit has it (the tokens: the app's own). */
export function kitText(file: string): string {
  if (file !== 'acb-tokens.css') return readFileSync(join(FROM, file), 'utf8')
  const tokens = ['primitives.css', 'theme.css'].map(f => readFileSync(join(REPO, 'shared', 'design-tokens', f), 'utf8')).join('\n')
  return `/* The app's design tokens (copied by acb-kit from shared/design-tokens; do not edit here). */\n${tokens}`
}

/** The kit's file as it is written into a plugin, with its sha256 in the first line. */
export function stamped(file: string): string {
  const text = kitText(file)
  const h = readHeader(text)
  const needs = h && h.needs.length ? ` needs ${h.needs.map(n => `${n.name}>=${n.atLeast}`).join(' ')}` : ''
  const body = h ? h.body : text
  const first = `/* acb-kit part: ${h?.name ?? file}${h?.version ? ` ${h.version}` : ''}${needs}`
  return `${first} sha256:${sha(`${first} */\n${body}`)} */\n${body}`
}

/** What the kit wrote before copies had their first line (2026-12-17 to -22). */
const BEFORE = (): Record<string, string[]> => JSON.parse(readFileSync(join(FROM, 'before-headers.json'), 'utf8'))

/** Whether the plugin's writer changed the copy (a file the kit never wrote counts as changed). */
export function isChanged(file: string, text: string): boolean {
  const h = readHeader(text)
  return h && h.sha ? h.sha !== stampOf(text) : !(BEFORE()[file] ?? []).includes(sha(text))
}

export interface SyncAsk {
  /** Parts to add (`table`); what they need comes with them. */
  add?: string[]
  /** Changed copies to write over, by name. */
  replace?: string[]
  /** Renew the unchanged ones though others are changed. */
  rest?: boolean
}
export interface SyncResult { written: string[]; changed: string[]; problems: string[] }

const least = (version: string | null, atLeast: string) => {
  const [a, b] = (version ?? '0.0').split('.').map(Number)
  const [x, y] = atLeast.split('.').map(Number)
  return a === x && b >= y
}
const fileOf = (given: string) => {
  const name = given.replace(/^(ui\/)?(acb\/)?/, '')
  return BASIC.includes(name) ? name : name === 'parts.css' ? 'acb/parts.css' : `acb/${name.replace(/\.js$/, '')}.js`
}
/** A link among the folders and the file itself, a broken one too: writing would change a file of somewhere else. */
const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true

/**
 * Renew the copies a plugin has and add the ones asked for. All or nothing: with a changed copy not named in `replace`,
 * nothing is written unless `rest` says to go on around it (the parts work together, and a changed one was never tried
 * beside the new ones). A part that only comes in anew is added beside a changed one: its `needs` say whether they fit.
 */
export function syncParts(versionDir: string, ask: SyncAsk = {}): SyncResult {
  const ui = join(versionDir, 'ui')
  const at = (file: string) => join(ui, ...file.split('/'))
  const problems: string[] = []
  if (!existsSync(join(versionDir, 'plugin.yaml'))) return { written: [], changed: [], problems: [`${versionDir} に plugin.yaml がありません（版のフォルダを書いてください）`] }
  const kitHas = new Set([...BASIC, 'acb/parts.css', ...optional().map(f => `acb/${f}`)])
  const wanted = new Set([...BASIC, ...[...kitHas].filter(f => existsSync(at(f)) && readHeader(readFileSync(at(f), 'utf8')) !== null)])
  for (const name of [...(ask.add ?? []), ...(ask.replace ?? [])]) {
    const file = fileOf(name)
    if (kitHas.has(file)) wanted.add(file)
    else problems.push(`「${name}」という部品はありません（${partNames().join(' / ')}）`)
  }
  // A Set goes on to what is added while it is read, so what a needed one needs comes too.
  for (const f of wanted) if (f.startsWith('acb/')) for (const n of readHeader(kitText(f))?.needs ?? []) wanted.add(fileOf(n.name))
  if ([...wanted].some(f => f.startsWith('acb/'))) { wanted.add('acb/base.js'); wanted.add('acb/parts.css') }

  for (const f of [...wanted, LOOK]) for (const path of new Set([ui, dirname(at(f)), at(f)])) {
    if (isLink(path)) problems.push(`${path} は、ほかの場所へのリンクです。書くとリンクの先が変わるので、何もしていません`)
  }
  if (problems.length) return { written: [], changed: [], problems: [...new Set(problems)] }

  const replace = new Set((ask.replace ?? []).map(fileOf))
  const changed: string[] = []
  const write = new Map<string, string>()
  const versions = new Map<string, PartHeader>()
  for (const file of wanted) {
    const now = existsSync(at(file)) ? readFileSync(at(file), 'utf8') : null
    const kept = now !== null && isChanged(file, now) && !replace.has(file)
    const text = kept ? now : stamped(file)
    if (kept) changed.push(file)
    else if (now === null || lf(now) !== text) write.set(file, text)
    const h = readHeader(text)
    if (h) versions.set(h.name, h)
  }
  // Only what is written now must fit; what is already there is the writer's.
  for (const text of write.values()) { const h = readHeader(text)!; for (const n of h.needs) {
    const has = versions.get(n.name)
    if (!least(has?.version ?? null, n.atLeast)) problems.push(`${h.name} には ${n.name} ${n.atLeast} 以上が要りますが、${has?.version ? `${has.version} です` : 'ありません（1行目の版が読めません）'}`)
  } }
  const onlyAdding = [...write.keys()].every(f => !existsSync(at(f)))
  if (problems.length || (changed.length && !ask.rest && !onlyAdding)) return { written: [], changed: changed.map(f => `ui/${f}`), problems }
  if (wanted.has('acb/base.js') && !existsSync(at(LOOK))) write.set(LOOK, readFileSync(join(FROM, LOOK), 'utf8'))
  if (write.size === 0) return { written: [], changed: changed.map(f => `ui/${f}`), problems }
  // Whole files in a folder of this run's own first, so stopping halfway leaves no cut file and touches no file of the writer's.
  mkdirSync(ui, { recursive: true })
  const temp = mkdtempSync(join(ui, '.acb-kit-'))
  const ready = [...write].map(([file, text], i) => ({ file, text, from: join(temp, String(i)) }))
  try {
    for (const r of ready) writeFileSync(r.from, r.text)
    for (const r of ready) {
      mkdirSync(dirname(at(r.file)), { recursive: true })
      renameSync(r.from, at(r.file))
    }
  } finally { rmSync(temp, { recursive: true, force: true }) }
  return { written: [...write.keys()].sort().map(f => `ui/${f}`), changed: changed.map(f => `ui/${f}`), problems }
}
