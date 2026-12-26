import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const icacls = (place: string, ...args: string[]) =>
  execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'), [place, ...args], { stdio: 'pipe', windowsHide: true })

/**
 * No file can be made, removed or renamed in `dir` (what is in them can still be changed) until the answer is called.
 * (Seen on Windows: a folder in it can still be moved away; hold a file in that folder open instead.)
 * Windows does not follow chmod here: the same is refused to everyone (S-1-1-0) by its own rules.
 */
export function readOnly(dir: string): () => void {
  if (process.platform !== 'win32') {
    const { mode } = fs.statSync(dir)
    fs.chmodSync(dir, 0o555)
    return () => fs.chmodSync(dir, mode & 0o7777)
  }
  // New files and folders, and taking a child away; the second: a child's own right to be taken away.
  icacls(dir, '/deny', '*S-1-1-0:(WD,AD,DC)', '*S-1-1-0:(OI)(CI)(NP)(IO)(DE)')
  return () => { icacls(dir, '/remove:d', '*S-1-1-0') }
}

/** The contents of `file` cannot be read until the answer is called. */
export function unreadable(file: string): () => void {
  if (process.platform !== 'win32') {
    const { mode } = fs.statSync(file)
    fs.chmodSync(file, 0o000)
    return () => fs.chmodSync(file, mode & 0o7777)
  }
  icacls(file, '/deny', '*S-1-1-0:(RD)')
  return () => { icacls(file, '/remove:d', '*S-1-1-0') }
}
