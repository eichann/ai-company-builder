// Signing out clears everything the app kept of the person: each part made in main.ts, or in a wiring file main.ts
// hands `onSignOut` to, says so where it is made (electron/services/sign-out.ts). A part that could be cleared and is not registered fails here, by its type and not by a
// list to keep: whatever offers `clear()`, `signedOut()`, `forget()`… without arguments is one, unless it is named below
// with the reason it holds nothing for the next person. A part that keeps something and offers no such function is not seen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { createSignOut } from '../electron/services/sign-out'

const CLIENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAIN = path.join(CLIENT, 'electron/main.ts')

/** A function of these names, called with nothing, lets go of all its part holds. */
const LETS_GO = /^(signedOut|clear|forget|stop|close|reset|advance)(All|Everything|Watchers)?$/

/** Parts that could be cleared and are not at a sign-out. A name that no longer applies fails too. */
const NOT_THE_PERSONS: Record<string, string> = {
  browserBrowseDeps: 'only hands parts to two readers; what of it can be forgotten is cleared under its own name (browserPlans, browserCarried)',
  claudeSignIn: 'the sign-in of Claude Code on this computer, not of an ACB account',
  session: 'the sign-in itself: the sign-out clears it (features/auth/ipc.ts)',
  tomariOnScreen: 'kept with its person, and answered to that person only',
  tomariSession: 'its conversations are kept with their person, and answered to that person only',
  keptLogins: '`stop` ends keeping logins until the app starts again; `browser.signedOut` removes the kept ones',
  reminderLooks: 'asks who is signed in at every look, and forgets the one before by itself',
  gitSync: 'which names a path may have on the server, for a minute: the next person syncs in the same company',
  files: 'watches the folders open on screen; what the next person may open is decided by the closed folders',
}

/** What has to go first, exactly: adding to a stage whose order means something is a decision. */
const FIRST = {
  stopWork: ["chatTurns?.abortAll('signed-out')"],
  closeFolders: ['allowedRoots.clear()', '{ rootsOwner = null }', '{ signedInEmail = null }'],
}

interface Main { registered: Record<string, ts.ArrowFunction[]>; parts: Map<string, string[]> }

function readMain(): Main {
  const config = ts.getParsedCommandLineOfConfigFile(path.join(CLIENT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => assert.fail(ts.flattenDiagnosticMessageText(d.messageText, '\n')) })!
  const program = ts.createProgram({ rootNames: [MAIN, ...config.fileNames.filter(f => f.endsWith('.d.ts'))], options: config.options })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(MAIN)!
  const registered: Main['registered'] = {}
  const parts: Main['parts'] = new Map()

  const optional = (p: ts.Symbol) => !!p.valueDeclaration && ts.isParameter(p.valueDeclaration) && checker.isOptionalParameter(p.valueDeclaration)
  const hidden = (p: ts.Symbol) => !!p.valueDeclaration && (ts.getCombinedModifierFlags(p.valueDeclaration) & ts.ModifierFlags.NonPublicAccessibilityModifier) !== 0
  const letsGo = (type: ts.Type, at: ts.Node, inside: boolean): string[] => type.getProperties().filter(p => !hidden(p)).flatMap(p => {
    const own = checker.getTypeOfSymbolAtLocation(p, at)
    const calls = own.getCallSignatures()
    if (calls.length > 0) return LETS_GO.test(p.name) && calls.some(c => c.parameters.every(optional)) ? [p.name] : []
    return inside && own.flags & ts.TypeFlags.Object ? letsGo(own, at, false).map(name => `${p.name}.${name}`) : []
  })

  const scan = (statements: readonly ts.Statement[]) => {
    for (const statement of statements) {
      if (ts.isVariableStatement(statement)) {
        for (const { name } of statement.declarationList.declarations) {
          const names = ts.isIdentifier(name) ? [name] : name.elements.flatMap(e => (ts.isBindingElement(e) && ts.isIdentifier(e.name) ? [e.name] : []))
          for (const n of names) {
            const found = letsGo(checker.getNonNullableType(checker.getTypeAtLocation(n)), n, true)
            if (found.length > 0) parts.set(n.text, found)
          }
        }
      }
      // Not inside a condition or a function: one there may never be registered.
      if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue
      const { expression: callee, arguments: args } = statement.expression
      if (!ts.isPropertyAccessExpression(callee) || callee.expression.getText() !== 'onSignOut') continue
      assert.ok(args.length === 1 && ts.isArrowFunction(args[0]), `written as onSignOut.${callee.name.text}(() => …): ${statement.getText()}`)
      ;(registered[callee.name.text] ??= []).push(args[0] as ts.ArrowFunction)
    }
  }
  scan(source.statements)

  // The features put together in a file of their own (`wireTomari(ipc, { …, onSignOut })`): the parts made there.
  const wiring = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.some(a => ts.isObjectLiteralExpression(a) && a.properties.some(p => p.name?.getText() === 'onSignOut'))) {
      const made = checker.getResolvedSignature(node)?.declaration
      assert.ok(made && ts.isFunctionDeclaration(made) && made.body, `a plain function: ${node.expression.getText()}`)
      scan(made.body.statements)
    }
    ts.forEachChild(node, wiring)
  }
  wiring(source)
  return { registered, parts }
}

const main = readMain()
/** `part.clear()` or `part.context.advance()`: the part, and what of it is called. */
const cleaned = (fn: ts.ArrowFunction): string | null => {
  const body = fn.body
  return ts.isCallExpression(body) && body.arguments.length === 0 ? body.expression.getText() : null
}

test('a part made in main.ts or in a wiring file that can be cleared is cleared at a sign-out, or says why not', () => {
  assert.ok(main.parts.size > 30, `only ${main.parts.size} parts seen: the types were not read`)
  const calls = new Set(Object.values(main.registered).flat().map(cleaned))
  const forgotten = [...main.parts].filter(([part, ways]) => !ways.some(way => calls.has(`${part}.${way}`))).map(([part]) => part)
  assert.deepEqual(forgotten.sort(), Object.keys(NOT_THE_PERSONS).sort())
})

test('the AI stops first, then the company folders close and nobody is signed in; only then is the rest forgotten', () => {
  const written = (stage: string) => (main.registered[stage] ?? []).map(fn => fn.body.getText())
  assert.deepEqual(written('stopWork'), FIRST.stopWork)
  assert.deepEqual(written('closeFolders'), FIRST.closeFolders)
  const ran: string[] = []
  const { on, run } = createSignOut()
  on.forget(() => ran.push('forget 1'))
  on.closeFolders(() => ran.push('close'))
  on.forget(() => ran.push('forget 2'))
  on.stopWork(() => ran.push('stop'))
  run()
  assert.deepEqual(ran, ['stop', 'close', 'forget 1', 'forget 2'])
})

test('one that fails never leaves the others’ things to the next person', t => {
  const said = t.mock.method(console, 'error', () => {})
  const ran: string[] = []
  const { on, run } = createSignOut()
  on.stopWork(() => { throw new Error('the AI could not be stopped') })
  on.closeFolders(() => ran.push('close'))
  on.forget(() => { throw new Error('one part') })
  on.forget(() => ran.push('forget'))
  run()
  assert.deepEqual(ran, ['close', 'forget'])
  assert.equal(said.mock.callCount(), 2)
})
