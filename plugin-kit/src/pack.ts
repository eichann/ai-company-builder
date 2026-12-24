/**
 * `acb-kit pack <folder>`: the kit's check and demo as a program that stands alone (src/packed.ts), with the demo's
 * pieces built already. Made where the core's sources are; used where they are not.
 *
 * The one thing that differs from the kit itself is where the pieces come from: pieces-built.ts (Vite, esbuild, git, the
 * source tree) is left out and pieces-packed.ts put in its place. Whatever else the program would need from outside its
 * folder is refused as it is packed, not found missing where it runs.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { PIECE_FILES } from './demo/pieces'
import { piecesFolder } from './demo/pieces-built'
import { PIECES_DIR } from './demo/pieces-packed'

const HERE = dirname(fileURLToPath(import.meta.url))
export const PROGRAM = 'acb-kit-demo.mjs'

export async function pack(given: string): Promise<string> {
  const out = resolve(given)
  // Only a folder holding nothing but what this command writes is written over: it is emptied, folders in it included.
  const own = new Set([PROGRAM, ...Object.values(PIECE_FILES).map(f => join(PIECES_DIR, f))])
  if (existsSync(out) && readdirSync(out, { recursive: true, withFileTypes: true }).some(f => !own.has(relative(out, join(f.parentPath, f.name))) && !(f.isDirectory() && f.parentPath === out && f.name === PIECES_DIR))) {
    throw new Error(`${out} には、ほかのファイルがあります。新しいフォルダを選んでください`)
  }
  const pieces = piecesFolder()
  const making = `${out}.${process.pid}`
  try {
    mkdirSync(join(making, PIECES_DIR), { recursive: true })
    const { metafile } = await build({
      entryPoints: [join(HERE, 'packed.ts')], outfile: join(making, PROGRAM), bundle: true, platform: 'node', format: 'esm', target: 'node20',
      charset: 'utf8', legalComments: 'eof', logLevel: 'silent', metafile: true,
      // A package in the older form asks for Node's own modules through `require`.
      banner: { js: "import { createRequire as acbRequire } from 'node:module'; const require = acbRequire(import.meta.url);" },
      plugins: [{ name: 'packed-pieces', setup(b) { b.onResolve({ filter: /\/pieces-built$/ }, () => ({ path: join(HERE, 'demo', 'pieces-packed.ts') })) } }],
    })
    const needed = Object.values(metafile.outputs).flatMap(o => o.imports).filter(i => i.external && !builtinModules.includes(i.path.replace(/^node:/, ''))).map(i => i.path)
    if (needed.length > 0) throw new Error(`固めた道具が、外の部品を使っています: ${[...new Set(needed)].join('・')}`)
    for (const file of Object.values(PIECE_FILES)) copyFileSync(join(pieces, file), join(making, PIECES_DIR, file))
    rmSync(out, { recursive: true, force: true })
    renameSync(making, out)
  } finally { rmSync(making, { recursive: true, force: true }) }
  return out
}
