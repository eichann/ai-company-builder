/** A path written with `/`, as the tests' lists of files are, whatever separator this computer uses. */
import path from 'node:path'

export const slashed = (p: string): string => p.split(path.sep).join('/')
