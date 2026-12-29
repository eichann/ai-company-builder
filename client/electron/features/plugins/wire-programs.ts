// The plugin programs' ports from what main.ts holds. Here, not in main.ts, so that who counts as 「人がいない」 is run by a
// test: main.ts hands the objects themselves in.
import { createProgramRunner, type ProgramProcessDeps } from './program-process'
import { createPluginPrograms, type PluginProgramsDeps } from './programs'

export interface PluginProgramsWiring {
  /** The plugin's verified package files (protocol.ts). */
  files: { file(companyId: string, plugin: { id: string; version: string }, path: string): Promise<Buffer | null> }
  privateFolders: { mine(companyId: string): Promise<{ success: true; folders: Array<{ path: string }> } | { success: false }> }
  writeArea: PluginProgramsDeps['writeArea']
  /** 「AI の番」 and the other runs this app holds (features/ai-turns/claims.ts). */
  runs: { runsConversation(conversationId: string): boolean; pluginStepRunFiles(conversationId: string): readonly string[] }
  /** とまり's finishing of a consultation; `enforced`: it was started without a press. */
  finishing: (conversationId: string) => { enforced?: boolean } | null | undefined
  kept: NonNullable<PluginProgramsDeps['kept']>
  start: ProgramProcessDeps['start']
  wasm: ProgramProcessDeps['wasm']
}

export function wirePluginPrograms(w: PluginProgramsWiring) {
  return createPluginPrograms({
    source: async (companyId, plugin, file) => (await w.files.file(companyId, plugin, file))?.toString('utf8') ?? null,
    privateFolders: async companyId => {
      const mine = await w.privateFolders.mine(companyId)
      return mine.success ? mine.folders.map(f => f.path) : null
    },
    writeArea: w.writeArea,
    kept: w.kept,
    // A run this app holds, or とまり's finishing started without a press: nobody is there.
    unattendedFiles: conversationId => w.runs.runsConversation(conversationId) || w.finishing(conversationId)?.enforced ? w.runs.pluginStepRunFiles(conversationId) : null,
    run: createProgramRunner({ start: w.start, wasm: w.wasm }),
  })
}
