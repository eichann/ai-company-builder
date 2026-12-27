// The one place that says whether a file on disk is text the app may show, edit and save.
import { isUtf8 } from 'buffer'
import fs from 'fs'
import { NOT_TEXT, type FileText } from '../../../shared/file-text'

/**
 * The text of `file`, by its bytes: valid UTF-8 (a BOM is kept) goes back to the same bytes when saved, and nothing else
 * does. A NUL is in no text either (an old archive of plain texts is valid UTF-8). A file that is there but cannot be read
 * (locked, too large, a folder) is not text, never 「無い」: a save makes a missing file again.
 */
export async function readTextFile(file: string): Promise<FileText> {
  try {
    const bytes = await fs.promises.readFile(file)
    return isUtf8(bytes) && !bytes.includes(0) ? bytes.toString('utf-8') : NOT_TEXT
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : NOT_TEXT
  }
}
