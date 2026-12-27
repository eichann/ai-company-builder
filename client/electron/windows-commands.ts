/**
 * What a command may do on a Windows PC, for the private-read guard (private-read-guard.ts), which asks here as well as
 * its own lists when the company folder is a Windows one: PowerShell and cmd.exe have other words for reading, writing
 * and sending than sh, take any case, and are started from Git Bash too.
 *
 * `mayReadUnseen` lists what is known to read only what it names; everything else may read more. The other two list the
 * words that write or send, as the Mac's do.
 *
 * Pure: words alone, nothing is run or looked up.
 */
import { belowDrive } from '../shared/pc-path'

/** A shell that runs what it is given as its own commands. */
const SHELLS = ['powershell', 'pwsh', 'cmd', 'wsl']
const SENDS = [
  'curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'start-bitstransfer', 'bitsadmin', 'certutil', 'send-mailmessage', 'ftp', 'tftp', 'ssh', 'scp', 'sftp', 'plink', 'pscp',
  'nc', 'ncat', 'telnet', 'net', 'net1', 'new-psdrive', 'new-smbmapping', 'invoke-command', 'icm', 'enter-pssession', 'new-pssession', 'test-netconnection', 'tnc', 'nslookup', 'resolve-dnsname',
  'start', 'start-process', 'saps', 'explorer', 'invoke-item', 'ii', 'msedge', 'chrome', 'firefox', 'mshta',
]
const WRITES = [
  ...SHELLS, 'copy', 'cp', 'copy-item', 'cpi', 'move', 'mv', 'move-item', 'mi', 'ren', 'rename-item', 'rni', 'xcopy', 'robocopy', 'mklink', 'replace', 'expand', 'esentutl', 'fsutil', 'set-content', 'sc',
  'add-content', 'ac', 'out-file', 'tee-object', 'tee', 'new-item', 'ni', 'export-csv', 'epcsv', 'export-clixml', 'start-transcript', 'compress-archive', 'expand-archive', 'tar',
  'invoke-expression', 'iex', 'add-type', 'new-object', 'py', 'python', 'python3', 'node', 'ruby', 'perl', 'wscript', 'cscript', 'rundll32', 'regsvr32', 'msbuild', 'wmic', 'schtasks',
]
/** A word where a command may stand: after a separator, a quote, an opening bracket or a folder (`C:\…\curl.exe`), up to a space, a separator or a switch (`start/b`). */
const wordOf = (words: readonly string[]) => new RegExp(`(^|[\\s;&|({"'\`\\\\/@=])(${words.join('|')})(\\.(exe|cmd|bat|com))?(?=$|[\\s;&|)}"'\`,]|/[a-z?]{1,3}(?:$|[\\s:]))`, 'i')
const SENDS_RE = wordOf(SENDS)
const WRITES_RE = wordOf(WRITES)
const RUNS_RE = wordOf([...SHELLS, 'invoke-expression', 'iex', 'py', 'python', 'python3', 'node', 'wscript', 'cscript'])
/** A script run as a command (one that is only read or named is not), or .NET called by name: it may do anything. */
const SCRIPT = String.raw`\.(ps1|psm1|bat|cmd|vbs|vbe|js|wsf|hta)`
const SCRIPT_RE = new RegExp(String.raw`(^|[;&|({\r\n])\s*(\w+=\S*\s+)*([.&]\s+)?("[^"]*${SCRIPT}"|'[^']*${SCRIPT}'|[^\s"';&|(){}]+${SCRIPT}(?=$|[\s;&|)}]))|\[[a-z][\w.]*\]\s*::`, 'i')
const NET_RE = /\bnet\.(webclient|http|sockets|mail)|\bhttp(client|webrequest)\b|\bcom(object)?\b.*\b(http|application)/i

/** May it send something off the PC? */
export const windowsSends = (text: string): boolean => SENDS_RE.test(text) || NET_RE.test(text)
/** May it write a file whose place is not read from it? */
export const windowsWrites = (text: string): boolean => WRITES_RE.test(text) || SCRIPT_RE.test(text)
/** Does it run the text it is given? */
export const windowsRuns = (text: string): boolean => RUNS_RE.test(text)

/** Commands that read the file or list the folder they name, and nothing else. */
const READS_WHAT_IT_NAMES = [
  'get-content', 'gc', 'type', 'cat', 'get-childitem', 'gci', 'dir', 'ls', 'echo', 'write-output', 'write-host', 'get-date', 'get-location', 'pwd', 'get-item', 'gi', 'test-path',
  'measure-object', 'measure', 'select-object', 'select', 'sort-object', 'sort', 'out-string', 'get-filehash', 'whoami', 'hostname', 'mkdir', 'md',
]
/** Their options that do not widen what is read (an option is read as PowerShell does only when it is written in full). */
const PLAIN_OPTIONS = ['-path', '-literalpath', '-encoding', '-raw', '-totalcount', '-tail', '-force', '-name', '-file', '-directory', '-first', '-last', '-line', '-word', '-character', '-l', '-a', '-la', '-al', '-n', '/b']

/** The command below the shell it is started in (`powershell.exe -NoProfile -Command "…"`, `cmd /d /c …`), or itself. */
function withoutShell(command: string): string {
  const shell = /^\s*(?:"[^"]*[\\/])?(?:[^\s"]*[\\/])?(powershell|pwsh|cmd)(?:\.exe)?"?\s+(.*)$/is.exec(command)
  if (!shell) return command
  const body = /^cmd$/i.test(shell[1])
    ? /^(?:\/[dsq]\s+)*\/c\s+(.*)$/is.exec(shell[2])?.[1]
    : /^(?:-(?:noprofile|nologo|noninteractive)\s+)*-(?:command|c)\s+(.*)$/is.exec(shell[2])?.[1]
  if (body === undefined) return command
  const quoted = /^(["'])(.*)\1\s*$/s.exec(body)
  return quoted ? quoted[2] : body
}

/** Written another way than a plain path or word: a variable, a pattern, an escape, a list, a quote or a dash PowerShell also takes. */
const NOT_PLAIN = /[*?[\]$`~%^@!{}(),<\u2013-\u2015\u2018-\u201F]|\.\./
/** A word, or the whole of one in quotes. */
const WORD = String.raw`(?:"[^"]*"|'[^']*'|[^\s"']+)`
const WORDS_RE = new RegExp(String.raw`^\s*(?:${WORD}(?:\s+${WORD})*)?\s*$`)

/** A word as one spelling only: no doubled or dotted step, no dot or space at a name's end, no colon but a drive's. */
function isPlainWord(word: string): boolean {
  const said = word.replace(/^(["'])(.*)\1$/s, '$2')
  const path = belowDrive(said).replace(/^\.[\\/]/, '')
  return !/:|[^\\/][\\/]{2}|[. ](?=[\\/]|$)/.test(path)
}

/**
 * May the command read a file it does not name in words the guard finds? Only a command made of nothing but
 * `READS_WHAT_IT_NAMES` with plain words may not: an option not listed, another program or anything not read here may.
 */
export function mayReadUnseen(command: string): boolean {
  const text = withoutShell(command)
  if (NOT_PLAIN.test(text)) return true
  return text.split(/[;&|\r\n]+/).some(part => {
    if (!WORDS_RE.test(part)) return true
    const [program, ...rest] = part.match(new RegExp(WORD, 'g')) ?? []
    if (program === undefined) return false
    return !READS_WHAT_IT_NAMES.includes(program.toLowerCase())
      || rest.some(word => !isPlainWord(word) || (/^[-/]/.test(word) && !/^\/[^/\s]+\//.test(word) && !PLAIN_OPTIONS.includes(word.toLowerCase())))
  })
}
