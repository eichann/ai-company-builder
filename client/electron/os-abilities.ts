// What this computer's system lets the app do, answered in one place. Ask by what is needed ("can Codex run here?"),
// not by the system's name: when a system learns something, its line here changes and no caller does.
//
// - An ability is not permission. What the company allows (`decideTurnSandbox`'s settings, a plan's approval) is decided
//   apart from this, and `false` here never means "safe without it": the caller says it cannot, or records only.
// - How something is done on each system (starting a program, git's askpass file, a PATH) is not asked here: it stays in
//   the one file that does it. tests/architecture-boundaries.test.ts lists the files that may look at the system's name.
import { sandboxPlatform } from '../shared/agents/sandbox-policy'

export interface OsAbilities {
  /** An AI's commands can be enclosed (the company sandbox). */
  enclosesCommands: boolean
  /** The app can run Codex: consultations, its text jobs and the hand-over memo. */
  runsCodex: boolean
  /** Bash is an AI's one way in to run a command, and the app reads it. Elsewhere a tool that runs one another way is not given. */
  commandsRunInShAlone: boolean
  /** The app's own speech recognition runs. */
  recognizesSpeech: boolean
  /** A window can lie under every app's ordinary windows. */
  keepsWindowBehind: boolean
  /** The system draws a Word or Excel file to be read, with no window. */
  drawsDocuments: boolean
  /** A key sent into a page edits its text only with the system's editing command beside it, and the command key is Meta. */
  editsByCommand: boolean
}

/** `platform` is given by tests only. */
export function osAbilities(platform: NodeJS.Platform = process.platform): OsAbilities {
  return {
    enclosesCommands: sandboxPlatform(platform),
    runsCodex: platform !== 'win32',
    commandsRunInShAlone: platform !== 'win32',
    recognizesSpeech: platform === 'darwin',
    // Elsewhere the call that lowers a window would keep it on top of them all.
    keepsWindowBehind: platform === 'darwin',
    drawsDocuments: platform === 'darwin',
    editsByCommand: platform === 'darwin',
  }
}
