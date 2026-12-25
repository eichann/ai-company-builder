/** The demo's pieces as `acb-kit pack` brings them: beside the packed program, built already. pack.ts puts this in the place of pieces-built.ts. */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPieces, type DemoPieces } from './pieces'

/** The folder of the pieces beside the packed program. */
export const PIECES_DIR = 'demo'
export const demoPieces = (): DemoPieces => readPieces(join(dirname(fileURLToPath(import.meta.url)), PIECES_DIR))
