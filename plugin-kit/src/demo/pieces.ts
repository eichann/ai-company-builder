/**
 * What every demo is put together from, the same whatever the plugin: ACB's own screens with the demo's guide (one script,
 * one style sheet) and the two scripts of the site sample. Four files in one folder, built once (pieces-built.ts, from
 * the core's sources) or brought along ready (pieces-packed.ts, in what `acb-kit pack` writes).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface DemoPieces { js: string; css: string; siteFrame: string; siteWindow: string }
export const PIECE_FILES: Readonly<Record<keyof DemoPieces, string>> = { js: 'demo.js', css: 'demo.css', siteFrame: 'site-frame.js', siteWindow: 'site-window.js' }

/** Throws when one is missing: a demo is never put together from part of them. */
export const readPieces = (dir: string): DemoPieces =>
  Object.fromEntries(Object.entries(PIECE_FILES).map(([name, file]) => [name, readFileSync(join(dir, file), 'utf8')])) as unknown as DemoPieces
