// Starting, watching and ending the process a plugin's program runs in (program-child.ts). No Electron here: the shell
// hands in how a process is started (electron-adapter.ts, `utilityProcess`). One run at a time; a run ends with its
// answer, its time limit, its memory limit or the process's death — the process is killed in every case.
import { PROGRAM_LIMITS } from '../../../../shared/core/plugin-program-declaration'
import type { ProgramInput, ProgramResult } from '../../../../shared/core/plugin-program-run'

export interface ProgramJob { source: string; input: ProgramInput; wasm: Uint8Array; memoryBytes: number; ms: number }

export interface ProgramProcess {
  send(job: ProgramJob): void
  onMessage(listener: (message: unknown) => void): void
  onExit(listener: () => void): void
  kill(): void
  /** What the OS counts it as using now; null: not known. */
  memoryBytes(): number | null
}

export interface ProgramProcessDeps {
  start: () => ProgramProcess
  /** The engine's WebAssembly file. */
  wasm: () => Promise<Uint8Array>
  limits?: { runMs: number; memoryBytes: number; processBytes: number }
  /** How often the process's memory is looked at. */
  watchMs?: number
}

/** Past the guest's own deadline, how long the process may take to answer before it is killed. */
const GRACE_MS = 5000

/** The child's answer, read as something that may be anything. */
function resultOf(message: unknown): ProgramResult {
  const m = message as Partial<Extract<ProgramResult, { ok: true }>> & { ok?: unknown; reason?: unknown } | null
  if (m?.ok === true && Array.isArray(m.files) && m.files.every(f => typeof f?.name === 'string' && f.bytes instanceof Uint8Array)) {
    return { ok: true, files: m.files, note: typeof m.note === 'string' ? m.note : null }
  }
  const reason = m?.reason === 'timeout' || m?.reason === 'memory' || m?.reason === 'output' ? m.reason : 'error'
  const said = (m as { message?: unknown } | null)?.message
  return { ok: false, reason, message: typeof said === 'string' ? said.slice(0, 300) : '' }
}

export function createProgramRunner(deps: ProgramProcessDeps) {
  const limits = deps.limits ?? PROGRAM_LIMITS
  let line: Promise<unknown> = Promise.resolve()

  async function once(source: string, input: ProgramInput, signal?: AbortSignal): Promise<ProgramResult> {
    const fail = (reason: 'timeout' | 'memory' | 'error'): ProgramResult => ({ ok: false, reason, message: '' })
    if (signal?.aborted) return fail('error')
    const wasm = await deps.wasm()
    const child = deps.start()
    let timer: ReturnType<typeof setTimeout> | undefined
    let watch: ReturnType<typeof setInterval> | undefined
    let stop: (() => void) | undefined
    try {
      return await new Promise<ProgramResult>(resolve => {
        child.onMessage(m => resolve(resultOf(m)))
        child.onExit(() => resolve(fail('error')))
        timer = setTimeout(() => resolve(fail('timeout')), limits.runMs + GRACE_MS)
        watch = setInterval(() => { if ((child.memoryBytes() ?? 0) > limits.processBytes) resolve(fail('memory')) }, deps.watchMs ?? 250)
        stop = () => resolve(fail('error'))
        signal?.addEventListener('abort', stop, { once: true })
        child.send({ source, input, wasm, memoryBytes: limits.memoryBytes, ms: limits.runMs })
      })
    } finally {
      clearTimeout(timer)
      clearInterval(watch)
      if (stop) signal?.removeEventListener('abort', stop)
      child.kill()
    }
  }

  return (source: string, input: ProgramInput, signal?: AbortSignal): Promise<ProgramResult> => {
    const turn = line.then(() => once(source, input, signal))
    line = turn.catch(() => undefined)
    return turn
  }
}

export type ProgramRunner = ReturnType<typeof createProgramRunner>
