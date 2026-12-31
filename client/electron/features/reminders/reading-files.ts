// The member's own ways of reading a site: `.personal/skills/<name>/watch.yaml` of their company folder, on this PC
// alone (sync carries no `.personal`). Only a file that stands there: a link leading out of the folder is not read.
import fs from 'node:fs'
import path from 'node:path'
import { WATCH_READING_LIMIT } from '../../../../shared/core/watch-reading'

export function readingFiles(companyRoot: string): Array<{ name: string; text: string }> {
  try {
    const skills = path.join(fs.realpathSync(companyRoot), '.personal', 'skills')
    return fs.readdirSync(skills).flatMap(name => {
      try {
        const file = fs.realpathSync(path.join(skills, name, 'watch.yaml'))
        const stat = fs.statSync(file)
        // In bytes, so roomier than the parser's characters.
        return file.startsWith(skills + path.sep) && stat.isFile() && stat.size <= WATCH_READING_LIMIT * 4 ? [{ name, text: fs.readFileSync(file, 'utf8') }] : []
      } catch { return [] }
    })
  } catch { return [] }
}
