/**
 * The server's layers are read from its imports (layering.test.ts): a module loaded by a call while the code runs
 * (`await import('../adapters/…')`, `require(…)`), or run by `import './x'`, is an import those checks do not see. So
 * the code the server runs is wired by plain `import … from` only; what needs an adapter is handed it by
 * composition.ts. There was no other use on 2026-12-25.
 */
import { describe, expect, it } from 'vitest'
import { relative, resolve } from 'path'
import { importsIn, importsOfFile, withoutComments } from '../../shared/testing/module-imports'
import { sourceFilesUnder } from '../../shared/testing/service-names'

const SRC = resolve(__dirname, '../../src')

/** The imports layering.test.ts cannot see, as they would be written. */
const unseen = (imports: ReturnType<typeof importsIn>) => imports.filter(i => i.runtime || i.sideEffect).map(i => i.spec)

describe('the server is wired by plain imports', () => {
  it('nothing the server runs loads a module by a call, or for its side effect', () => {
    const files = sourceFilesUnder(SRC)
    expect(files.length).toBeGreaterThan(500)
    const found = files.flatMap(file => {
      const rel = relative(SRC, file)
      // cli/: operator commands, each its own composition root; they set the environment before loading the database.
      if (rel.startsWith('cli/')) return []
      return unseen(importsOfFile(file)).map(spec => `${rel}: ${spec}`)
    })
    // The entry point reads .env before anything else is loaded.
    expect(found, 'import it at the top of the file; an adapter is handed in by composition.ts').toEqual(['index.ts: ./env'])
  })

  it('reads every way a module is imported (self-test)', () => {
    expect(unseen(importsIn([
      "import { a } from './a'", "import type { B } from './b'", "export { c } from './c'", "type D = import('./d').D",
      "const e = await import('./e')", 'const f = await import(`./f`)', "const g = require('./g')", 'const h = import(name)', "import './i'",
    ].join('\n')))).toEqual(['./e', './f', './g', '(computed)', './i'])
  })

  it('a /* that opens no comment hides nothing (self-test)', () => {
    const source = "// Caddy routes /api/* here\nimport { a } from './a'\nconst glob = 'refs/*' /* note */\nimport { b } from './b' // last\n/** Kept. */\n"
    expect(importsIn(source).map(i => i.spec)).toEqual(['./a', './b'])
    expect(withoutComments(source)).toBe("\nimport { a } from './a'\nconst glob = 'refs/*' \nimport { b } from './b' \n\n")
    expect(withoutComments('const x = <a>{/* note */}https://example.com</a> // end\n', 'x.tsx')).toBe('const x = <a>{}https://example.com</a> \n')
  })
})
