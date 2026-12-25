// The tables of the company folder on this PC, by name only: which file a member means when they name one in a message
// (member-given.ts). Nothing is opened, no link followed, no hidden folder entered.
import fs from 'node:fs'
import path from 'node:path'

const TABLE_RE = /\.(?:csv|tsv)$/i
const MOST = 50_000

/** Company paths of every table, or null when there is too much to look through (then no name is sure). */
export async function companyTables(companyRoot: string, most = MOST): Promise<string[] | null> {
  const found: string[] = []
  const open = ['']
  let seen = 0
  for (let dir = open.pop(); dir !== undefined; dir = open.pop()) {
    for (const e of await fs.promises.readdir(path.join(companyRoot, dir), { withFileTypes: true }).catch(() => [])) {
      if (++seen > most) return null
      const at = dir === '' ? e.name : `${dir}/${e.name}`
      if (e.name.startsWith('.')) continue
      if (e.isDirectory()) open.push(at)
      else if (e.isFile() && TABLE_RE.test(e.name)) found.push(at.normalize('NFC'))
    }
  }
  return found
}
