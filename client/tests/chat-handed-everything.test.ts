// The app hands its chat server everything it can answer (features/chat/server-config.ts `appChatServerConfig`). A part
// left out of main.ts would only be missing — no error, a guard that never answers — so leaving one out must not compile.
// Asked of the real main.ts: its text without these parts is what the typecheck reads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const CLIENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAIN = path.join(CLIENT, 'electron/main.ts')

const text = ts.sys.readFile(MAIN)!
const source = ts.createSourceFile(MAIN, text, ts.ScriptTarget.Latest, true)

/** The one call that starts the chat server, and what it is given. */
function handed(): ts.ObjectLiteralExpression[] {
  const starts: ts.CallExpression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === 'startChatServer') starts.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.equal(starts.length, 1, 'main.ts starts one chat server')
  const [config] = starts[0].arguments
  assert.ok(config && ts.isCallExpression(config) && config.expression.getText() === 'appChatServerConfig', 'started with appChatServerConfig(…), which asks for every part')
  return config.arguments.map(part => {
    assert.ok(ts.isObjectLiteralExpression(part), `written out, with no cast: ${part.getText().slice(0, 60)}`)
    return part
  })
}

/** What the typecheck says of main.ts without these parts. */
function without(object: ts.ObjectLiteralExpression, names: readonly string[]): string {
  const gone = names.map(name => {
    const property = object.properties.find(p => p.name?.getText() === name)
    assert.ok(property, `main.ts hands over ${name}`)
    return property
  })
  let changed = text
  for (const p of gone.sort((a, b) => b.pos - a.pos)) changed = changed.slice(0, p.pos) + changed.slice(changed.indexOf(',', p.end) + 1)
  const config = ts.getParsedCommandLineOfConfigFile(path.join(CLIENT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => assert.fail(ts.flattenDiagnosticMessageText(d.messageText, '\n')) })!
  const host = ts.createCompilerHost(config.options)
  const read = host.getSourceFile
  host.getSourceFile = (file, ...rest) => (path.resolve(file) === MAIN ? ts.createSourceFile(file, changed, ...rest) : read(file, ...rest))
  const program = ts.createProgram({ rootNames: [MAIN, ...config.fileNames.filter(f => f.endsWith('.d.ts'))], options: config.options, host })
  return program.getSemanticDiagnostics(program.getSourceFile(MAIN)).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).filter(m => m.includes('missing the following properties')).join('\n')
}

for (const [at, names] of [
  [0, ['narrowing', 'agentStop', 'companyFolderRefusal', 'beforeAiTurn']],
  [1, ['privateMarks', 'carriesPrivateReads', 'wordsFrom', 'stepWriteArea']],
] as const) {
  test(`main.ts does not compile without what holds a turn back: ${names.join(', ')}`, () => {
    const said = without(handed()[at], names)
    for (const name of names) assert.match(said, new RegExp(`\\b${name}\\b`), said || 'nothing was said')
  })
}
