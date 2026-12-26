// The IPC surface between the renderer and the main process, as data
// (tests/ipc-contract.test.ts compares it, as inventoryLines(), with
// ipc-inventory.txt).
//
//  - main: every ipcMain.handle / ipcMain.on channel, with the handler's
//    parameters as written (TypeScript AST of the files that import
//    electron), and every channel the main process sends to the window.
//  - preload: every function preload.ts exposes as window.electronAPI, the
//    IPC call(s) it makes when called (found by calling it against the fake
//    ipcRenderer: method, channel, which of its arguments are forwarded).
//  - types: only what the contract's own source does not show (typeNotInContract). The rest would be a copy of
//    shared/ipc-contract.ts: a change there is in the PR's diff already, and preload.ts, the handlers and the renderer
//    are typed from it, so one side changed alone does not compile.
//  - unmatched: the cross-checks — handlers no preload function calls, sends
//    nobody listens to, preload functions the renderer (src/) never calls.
//    These are the dead-code candidates; they are reported, not enforced.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import * as electronFake from './fake-electron.ts'
import { slashed } from '../../../shared/testing/paths'

const CLIENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
/** The IPC contract: channel types and window.electronAPI (ElectronAPI). */
export const CONTRACT_FILE = 'shared/ipc-contract.ts'
/** Area files whose interfaces the contract's composites may extend (read when the folder exists). */
export const CONTRACT_AREA_DIR = 'shared/ipc'

/** Every file of the contract: CONTRACT_FILE, then CONTRACT_AREA_DIR's `*.ts` in name order. */
export function contractFiles(): string[] {
  const dir = path.join(CLIENT, CONTRACT_AREA_DIR)
  const areas = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter(n => n.endsWith('.ts') && !n.endsWith('.d.ts')).sort().map(n => `${CONTRACT_AREA_DIR}/${n}`)
    : []
  return [CONTRACT_FILE, ...areas]
}

/**
 * The interfaces CONTRACT_FILE exports that make up the contract, with the
 * channel kind their members list (null: ElectronAPI, window.electronAPI).
 * Each may `extends` interfaces of the contract's files (areas); their
 * members are recorded under the composite's name, so moving a member from
 * the composite into an area it extends changes no inventory line.
 */
export const CONTRACT_COMPOSITES: Record<string, keyof ContractChannels | null> = {
  IpcInvokeChannels: 'invoke', IpcSendChannels: 'send', IpcSyncChannels: 'sync', IpcEventChannels: 'events', ElectronAPI: null,
}

/**
 * Main-process files that register IPC handlers or send to the window:
 * main.ts, voice-input.ts and every module under electron/features/.
 */
export function mainIpcFiles(): string[] {
  const files = ['electron/main.ts', 'electron/voice-input.ts']
  const walk = (rel: string) => {
    const dir = path.join(CLIENT, rel)
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = `${rel}/${entry.name}`
      if (entry.isDirectory()) walk(child)
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) files.push(child)
    }
  }
  walk('electron/features')
  return files
}
/** Variables holding the main process's IPC (Electron's, or the typed registrar). */
const IPC_TARGETS = new Set(['ipcMain', 'ipc'])

export interface MainChannel { file: string; params: string }

export interface Inventory {
  main: {
    handle: Record<string, MainChannel>
    on: Record<string, MainChannel>
    /** Channel (template literals as written) → files sending it. */
    send: Record<string, string[]>
  }
  /** `declared`: its type as the compiler resolves it, where the contract's source does not show it; null: no type at all. */
  preload: Record<string, { calls: string[]; declared?: string | null }>
  /**
   * The contract's files (contractFiles): the channels it lists per kind, and
   * every type they export as written, an interface per member (`Name.member`,
   * plus `Name` for its heading), a composite's members (those of the areas it
   * extends included) under the composite's name. The types are read here, not
   * recorded in ipc-inventory.txt.
   */
  contract: {
    channels: ContractChannels
    types: Record<string, string>
    /** Type names the contract's files take from other files. */
    imported: string[]
  }
  unmatched: {
    handlersWithoutPreloadCaller: string[]
    preloadCallsWithoutHandler: string[]
    sendsWithoutPreloadListener: string[]
    preloadListenersWithoutSender: string[]
    exposedButNotDeclared: string[]
    declaredButNotExposed: string[]
    preloadApiUnusedByRenderer: string[]
    /** Channels the running app uses but the contract does not list, or the other way round. */
    notInContract: string[]
    inContractButUnused: string[]
  }
}

export interface ContractChannels { invoke: string[]; send: string[]; sync: string[]; events: string[] }

/** The contract's files (absolute paths), the composite's file first. */
const contractPaths = () => contractFiles().map(rel => path.join(CLIENT, rel))

const programs = new Map<string, ts.Program>()
/** One compiler program over the contract's files (cached per file list). */
function contractProgram(files: string[]): ts.Program {
  const key = files.join('\n')
  let program = programs.get(key)
  if (!program) {
    program = ts.createProgram(files, {
      strict: true, noEmit: true, skipLibCheck: true,
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    })
    // Binding sets the parent pointers getText() and getSourceFile() walk.
    program.getTypeChecker()
    programs.set(key, program)
  }
  return program
}

const isExported = (statement: ts.Statement) =>
  ts.canHaveModifiers(statement) && !!ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)

/**
 * Each composite (CONTRACT_COMPOSITES) → the interface declarations whose
 * members are its own: its declarations in the first file, then every
 * interface they `extends`, depth first, each once. A base must be an
 * interface declared in one of the contract's files and may belong to one
 * composite only; anything else throws, so no member is read past silently.
 */
export function compositeDeclarations(files: string[] = contractPaths()): Map<string, ts.InterfaceDeclaration[]> {
  const program = contractProgram(files)
  const checker = program.getTypeChecker()
  const inContract = new Set(files.map(f => program.getSourceFile(f)).filter(Boolean))
  const main = program.getSourceFile(files[0])
  if (!main) throw new Error(`Cannot read ${files[0]}`)
  const owner = new Map<ts.InterfaceDeclaration, string>()
  const out = new Map<string, ts.InterfaceDeclaration[]>()
  const where = (node: ts.Node) => path.relative(CLIENT, node.getSourceFile().fileName)
  for (const composite of Object.keys(CONTRACT_COMPOSITES)) {
    const own = main.statements.filter((s): s is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(s) && s.name.text === composite && isExported(s))
    if (own.length === 0) throw new Error(`${where(main)} exports no interface ${composite}`)
    const family: ts.InterfaceDeclaration[] = []
    const visit = (declaration: ts.InterfaceDeclaration) => {
      if (family.includes(declaration)) return
      const other = owner.get(declaration)
      if (other) throw new Error(`${declaration.name.text} (${where(declaration)}) is part of both ${other} and ${composite}`)
      owner.set(declaration, composite)
      family.push(declaration)
      for (const clause of declaration.heritageClauses ?? []) {
        for (const base of clause.types) {
          let symbol = checker.getSymbolAtLocation(base.expression)
          if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
          const bases = (symbol?.declarations ?? []).filter(ts.isInterfaceDeclaration)
          if (bases.length === 0 || bases.length !== symbol?.declarations?.length || bases.some(b => !inContract.has(b.getSourceFile()))) {
            throw new Error(`${composite}: ${declaration.name.text} extends ${base.getText()}, which is not an interface of the contract's files (${files.map(f => path.relative(CLIENT, f)).join(', ')})`)
          }
          bases.forEach(visit)
        }
      }
    }
    own.forEach(visit)
    out.set(composite, family)
  }
  return out
}

/**
 * A member's name as the compiler keys it: `foo`, `'foo'`, `"foo"` and
 * `['foo']` (or a constant holding 'foo') are one name. A computed name that
 * is not one string or number literal type throws: it cannot be compared.
 */
function memberKey(checker: ts.TypeChecker, member: ts.TypeElement): string | null {
  const name = member.name
  if (!name) return null
  if (ts.isComputedPropertyName(name)) {
    const type = checker.getTypeAtLocation(name.expression)
    if (type.isStringLiteral() || type.isNumberLiteral()) return String(type.value)
    throw new Error(`Cannot tell the name of member ${name.getText()} (${path.relative(CLIENT, member.getSourceFile().fileName)}): use a literal name`)
  }
  return name.text
}

/**
 * Members declared in more than one interface of a composite (its own
 * declarations and the areas it extends). TypeScript accepts the same member
 * in two bases when both have the same type, so a channel or an ElectronAPI
 * key could be declared twice without any compile error; this finds it.
 * Overloads inside one declaration are one member.
 */
export function duplicateContractMembers(files: string[] = contractPaths()): string[] {
  const out: string[] = []
  const checker = contractProgram(files).getTypeChecker()
  for (const [composite, family] of compositeDeclarations(files)) {
    const owners = new Map<string, Set<string>>()
    for (const declaration of family) {
      const source = declaration.getSourceFile()
      const label = `${declaration.name.text} (${path.relative(CLIENT, source.fileName)}:${source.getLineAndCharacterOfPosition(declaration.getStart()).line + 1})`
      for (const member of declaration.members) {
        const key = memberKey(checker, member)
        if (key === null) continue
        const set = owners.get(key) ?? new Set<string>()
        set.add(label)
        owners.set(key, set)
      }
    }
    for (const [key, set] of owners) if (set.size > 1) out.push(`${composite}.${key}: ${[...set].join(', ')}`)
  }
  return out.sort()
}

/**
 * The channel names of the contract's channel interfaces, and its exported
 * types' text. A composite's members — its own and those of the areas it
 * extends — are recorded under the composite's name; every exported
 * interface or type alias of the contract's files gets its own heading line.
 */
export function contractFromSource(files: string[] = contractPaths()): Inventory['contract'] {
  const program = contractProgram(files)
  const families = compositeDeclarations(files)
  const partOfComposite = new Set([...families.values()].flat())
  const channels: ContractChannels = { invoke: [], send: [], sync: [], events: [] }
  const types: Record<string, string> = {}
  const recordMembers = (name: string, declaration: ts.InterfaceDeclaration) => {
    for (const member of declaration.members) {
      const text = squash(withoutComments(member.getText())).replace(/[;,]$/, '')
      types[`${name}.${member.name ? squash(member.name.getText()) : text}`] = text
    }
  }
  // A type name exported by two of the contract's files would share its lines (the later one's
  // text would hide the earlier one's): refused, like a second definition anywhere in the app.
  const declaredIn = new Map<string, string>()
  const imported = new Set<string>()
  for (const file of files) {
    const source = program.getSourceFile(file)
    if (!source) throw new Error(`Cannot read ${file}`)
    for (const statement of source.statements) {
      const names = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined
      if (names && ts.isNamedImports(names)) for (const e of names.elements) imported.add(e.name.text)
      if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) continue
      if (!isExported(statement)) continue
      const name = statement.name.text
      const first = declaredIn.get(name) ?? file
      if (first !== file) throw new Error(`${name} is exported by both ${path.relative(CLIENT, first)} and ${path.relative(CLIENT, file)}`)
      declaredIn.set(name, file)
      if (ts.isInterfaceDeclaration(statement)) {
        // The heading (`export interface X extends Y {`); the members on their own (below for a composite's).
        types[name] = `${squash(withoutComments(source.text.slice(statement.getStart(), statement.members.pos)))} }`
        if (!partOfComposite.has(statement)) recordMembers(name, statement)
      } else {
        types[name] = squash(withoutComments(statement.getText()))
      }
    }
  }
  for (const [composite, family] of families) {
    const kind = CONTRACT_COMPOSITES[composite]
    for (const declaration of family) {
      recordMembers(composite, declaration)
      if (!kind) continue
      for (const member of declaration.members) {
        const channel = member.name && literalText(member.name)
        if (channel) channels[kind].push(channel)
      }
    }
  }
  for (const list of Object.values(channels)) list.sort()
  return { channels, types: sorted(types), imported: [...imported].filter(n => !declaredIn.has(n)) }
}

/**
 * Whether a preload function's type says something the contract's source does not: the function is declared in another
 * file (voiceInput's), or a type the contract only imports is written out in it (`WorkAct` → `"stop" | "toCloud"`), so
 * a change in that other file changes the IPC surface with no change of the contract.
 */
export function typeNotInContract(name: string, resolved: string, contract: Inventory['contract']): boolean {
  const own = contract.types[`ElectronAPI.${name}`]
  if (own === undefined) return true
  const channels = [...own.matchAll(/'([^']+)'/g)].flatMap(m =>
    ['IpcInvokeChannels', 'IpcSendChannels', 'IpcSyncChannels', 'IpcEventChannels'].map(c => contract.types[`${c}.'${m[1]}'`] ?? ''))
  const words = (text: string) => new Set(text.match(/\w+/g))
  const [written, shown] = [words([own, ...channels].join(' ')), words(resolved)]
  return contract.imported.some(type => written.has(type) && !shown.has(type))
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim()
// Comments inside a declaration are not part of its shape.
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')

function parse(rel: string): ts.SourceFile {
  const file = path.join(CLIENT, rel)
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf-8'), ts.ScriptTarget.Latest, true)
}

function literalText(node: ts.Node | undefined): string | null {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.getText().slice(1, -1)
  return null
}

/** ipcMain.handle / ipcMain.on registrations and .send(<literal>) calls, from source. */
export function staticMainChannels(): Inventory['main'] {
  const out: Inventory['main'] = { handle: {}, on: {}, send: {} }
  for (const rel of mainIpcFiles()) {
    const where = slashed(path.relative('electron', rel))
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.name.text
        const target = node.expression.expression.getText()
        const channel = literalText(node.arguments[0])
        if (IPC_TARGETS.has(target) && (name === 'handle' || name === 'on') && channel !== null) {
          const fn = node.arguments[1]
          const params = fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
            ? fn.parameters.slice(1).map(p => squash(p.getText())).join(', ')
            : `<${fn ? squash(fn.getText()) : ''}>`
          out[name][channel] = { file: where, params }
        }
        if (name === 'send' && channel !== null) {
          const files = out.send[channel] ?? []
          if (!files.includes(where)) files.push(where)
          out.send[channel] = files
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(parse(rel))
  }
  return out
}

/**
 * Members of `ElectronAPI` (shared/ipc-contract.ts, what preload.ts implements
 * and src/shared/ipc/electron-api.ts declares as `Window['electronAPI']`): dotted name → the member's type as the
 * compiler resolves it (contract aliases expanded into parameters and
 * result), so a change to a channel's types shows up here.
 */
function declaredPreloadApi(): Record<string, string> {
  const file = path.join(CLIENT, CONTRACT_FILE)
  // The composite's resolved type: members of the areas it extends included.
  const program = contractProgram(contractPaths())
  const checker = program.getTypeChecker()
  const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(file)!)!
  const apiSymbol = checker.getExportsOfModule(moduleSymbol).find(s => s.name === 'ElectronAPI')
  if (!apiSymbol) throw new Error(`${CONTRACT_FILE} exports no ElectronAPI`)
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrowStyleSignature
  const out: Record<string, string> = {}
  const walk = (prefix: string, type: ts.Type) => {
    for (const member of type.getProperties()) {
      const memberType = checker.getTypeOfSymbol(member)
      const signatures = memberType.getCallSignatures()
      const name = prefix + member.name
      out[name] = squash(signatures.length === 1
        ? checker.signatureToString(signatures[0], undefined, flags)
        : checker.typeToString(memberType, undefined, flags))
      // A nested API object (voiceInput): its methods too.
      if (signatures.length === 0 && memberType.getProperties().length > 0) walk(`${name}.`, memberType)
    }
  }
  walk('', checker.getDeclaredTypeOfSymbol(apiSymbol))
  return out
}

/** Load preload.ts against the fake contextBridge / ipcRenderer and call every exposed function. */
export async function exercisePreload(): Promise<Record<string, string[]>> {
  const realRequire = createRequire(path.join(CLIENT, 'electron/preload.ts'))
  // preload.ts is CommonJS in the app (`require('electron')`); give it one.
  ;(globalThis as { require?: unknown }).require = (id: string) => (id === 'electron' ? electronFake : realRequire(id))
  await import('../../electron/preload.ts')
  const api = electronFake.renderer.exposed.electronAPI as Record<string, unknown>
  const out: Record<string, string[]> = {}
  const describe = (value: unknown, sentinels: string[]): string => {
    const i = sentinels.indexOf(value as string)
    if (i >= 0) return `$${i}`
    if (typeof value === 'function') return '<fn>'
    return JSON.stringify(value) ?? 'undefined'
  }
  const exercise = (prefix: string, obj: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(obj)) {
      const name = prefix + key
      if (value && typeof value === 'object') { exercise(`${name}.`, value as Record<string, unknown>); continue }
      if (typeof value !== 'function') { out[name] = [`<${typeof value}>`]; continue }
      const sentinels = Array.from({ length: value.length }, (_, i) => `<arg${i}>`)
      // Subscriptions take a callback first; their result is the unsubscribe.
      const args = key.startsWith('on') ? [() => {}] : sentinels
      electronFake.renderer.calls.length = 0
      let result: unknown
      try { result = (value as (...a: unknown[]) => unknown)(...args) } catch (error) { result = error }
      if (typeof result === 'function' && key.startsWith('on')) (result as () => void)()
      out[name] = electronFake.renderer.calls.map(c => `${c.method} ${c.channel}(${c.args.map(a => describe(a, sentinels)).join(', ')})`)
    }
  }
  exercise('', api)
  return out
}

/** Names the renderer calls on window.electronAPI (or an alias of it), voiceInput's as `voiceInput.x`. */
function rendererUses(): Set<string> {
  const used = new Set<string>()
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(p)
    }
  }
  walk(path.join(CLIENT, 'src'))
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf-8')
    const aliases = ['electronAPI', ...[...text.matchAll(/(?:const|let)\s+(\w+)\s*=\s*window\.electronAPI\b/g)].map(m => m[1])]
    for (const alias of aliases) {
      for (const m of text.matchAll(new RegExp(`\\b${alias}[?!]?\\.(?:(voiceInput)[?!]?\\.)?(\\w+)`, 'g'))) {
        used.add(m[1] ? `voiceInput.${m[2]}` : m[2])
        if (m[1]) used.add('voiceInput')
      }
    }
    // A data-access module's port (src/shared/ipc/electron-api.ts) names the methods it calls.
    for (const m of text.matchAll(/\bElectronPort<([^>]+)>/g)) {
      for (const name of m[1].matchAll(/'(\w+)'/g)) used.add(name[1])
    }
    for (const m of text.matchAll(/\bVoiceInputPort<([^>]+)>/g)) {
      used.add('voiceInput')
      for (const name of m[1].matchAll(/'(\w+)'/g)) used.add(`voiceInput.${name[1]}`)
    }
  }
  return used
}

const sorted = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))

/** Channel pattern as written (`agent-interaction:${event}`) → matcher. */
function channelMatcher(pattern: string): RegExp {
  return new RegExp(`^${pattern.split(/\$\{[^}]+\}/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^:]+')}$`)
}

export async function buildInventory(registered: { handle: string[]; on: string[] }): Promise<Inventory> {
  const main = staticMainChannels()
  // The AST is the source of the parameter text; the running app is the
  // authority on what is registered. They must agree, or the parse missed one.
  const missing = [
    ...registered.handle.filter(c => !main.handle[c]).map(c => `handle ${c}`),
    ...registered.on.filter(c => !main.on[c]).map(c => `on ${c}`),
    ...Object.keys(main.handle).filter(c => !registered.handle.includes(c)).map(c => `handle ${c} (in source, not registered)`),
    ...Object.keys(main.on).filter(c => !registered.on.includes(c)).map(c => `on ${c} (in source, not registered)`),
  ]
  if (missing.length > 0) throw new Error(`Static and runtime IPC registrations differ:\n${missing.join('\n')}`)

  const calls = await exercisePreload()
  const declared = declaredPreloadApi()
  const contract = contractFromSource()
  const preload: Inventory['preload'] = {}
  for (const name of Object.keys(calls)) {
    const type = declared[name] ?? null
    preload[name] = { calls: calls[name], ...(type === null || typeNotInContract(name, type, contract) ? { declared: type } : {}) }
  }

  const parsedCalls = Object.values(calls).flat().map(c => { const [method, rest] = c.split(' '); return { method, channel: rest.slice(0, rest.indexOf('(')) } })
  const invoked = new Set(parsedCalls.filter(c => c.method === 'invoke').map(c => c.channel))
  const sentToMain = new Set(parsedCalls.filter(c => c.method === 'send' || c.method === 'sendSync').map(c => c.channel))
  const listened = new Set(parsedCalls.filter(c => c.method === 'on').map(c => c.channel))
  const sendMatchers = Object.keys(main.send).map(p => ({ p, re: channelMatcher(p) }))
  const used = rendererUses()
  // What the running app uses, per contract kind: handlers (+ the preload's
  // invokes), ipcMain.on listeners (+ the preload's send / sendSync), and the
  // events the preload listens to (each a channel main sends, see below).
  const usedByKind = {
    invoke: new Set([...Object.keys(main.handle), ...invoked]),
    message: new Set([...Object.keys(main.on), ...sentToMain]),
    events: listened,
  }
  const contractMessages = new Set([...contract.channels.send, ...contract.channels.sync])

  return {
    main: { handle: sorted(main.handle), on: sorted(main.on), send: sorted(main.send) },
    preload: sorted(preload),
    contract,
    unmatched: {
      handlersWithoutPreloadCaller: Object.keys(main.handle).filter(c => !invoked.has(c)).sort(),
      preloadCallsWithoutHandler: [
        ...[...invoked].filter(c => !main.handle[c]),
        ...[...sentToMain].filter(c => !main.on[c]),
      ].sort(),
      sendsWithoutPreloadListener: Object.keys(main.send).filter(p => ![...listened].some(c => channelMatcher(p).test(c))).sort(),
      preloadListenersWithoutSender: [...listened].filter(c => !sendMatchers.some(m => m.re.test(c))).sort(),
      // A nested object (voiceInput) is declared by its type name as a whole.
      exposedButNotDeclared: Object.keys(calls).filter(n => !(n in declared) && !(n.split('.')[0] in declared)).sort(),
      declaredButNotExposed: Object.keys(declared).filter(n => !(n in calls) && !Object.keys(calls).some(k => k.startsWith(`${n}.`))).sort(),
      preloadApiUnusedByRenderer: Object.keys(calls).filter(n => !used.has(n)).sort(),
      notInContract: [
        ...[...usedByKind.invoke].filter(c => !contract.channels.invoke.includes(c)).map(c => `invoke ${c}`),
        ...[...usedByKind.message].filter(c => !contractMessages.has(c)).map(c => `send/sendSync ${c}`),
        ...[...usedByKind.events].filter(c => !contract.channels.events.includes(c)).map(c => `event ${c}`),
        ...Object.keys(main.send).filter(p => !contract.channels.events.some(c => channelMatcher(p).test(c))).map(c => `event ${c} (sent by main)`),
      ].sort(),
      inContractButUnused: [
        ...contract.channels.invoke.filter(c => !main.handle[c] || !invoked.has(c)).map(c => `invoke ${c}`),
        ...[...contractMessages].filter(c => !main.on[c] || !sentToMain.has(c)).map(c => `send/sendSync ${c}`),
        ...contract.channels.events.filter(c => !listened.has(c) || !sendMatchers.some(m => m.re.test(c))).map(c => `event ${c}`),
      ].sort(),
    },
  }
}

/**
 * The inventory as one fact per line, sorted (code-unit order, not the
 * locale's). Each line stands alone — no counts, no line numbers, nothing
 * derived from other entries — so two branches that each add a channel change
 * different lines, git merges them, and the merged file is what regenerating
 * on the merged code writes.
 */
export function inventoryLines(inventory: Inventory): string[] {
  const lines: string[] = []
  for (const kind of ['handle', 'on'] as const) {
    for (const [channel, c] of Object.entries(inventory.main[kind])) lines.push(`main.${kind} ${channel} @ ${c.file} (${c.params})`)
  }
  for (const [channel, files] of Object.entries(inventory.main.send)) {
    for (const file of files) lines.push(`main.send ${channel} @ ${file}`)
  }
  for (const [name, p] of Object.entries(inventory.preload)) {
    lines.push(`preload ${name} -> ${p.calls.length > 0 ? p.calls.join(' ; ') : '(no IPC)'}`)
    if (p.declared !== undefined) lines.push(`preload ${name} : ${p.declared ?? '(not declared)'}`)
  }
  for (const [kind, channels] of Object.entries(inventory.contract.channels)) {
    for (const channel of channels) lines.push(`contract.${kind} ${channel}`)
  }
  for (const [list, items] of Object.entries(inventory.unmatched)) {
    for (const item of items) lines.push(`unmatched.${list} ${item}`)
  }
  const bad = lines.find(line => /[\r\n]/.test(line))
  if (bad) throw new Error(`Inventory entry spans lines: ${bad.slice(0, 80)}`)
  return lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}
