/**
 * How long a command waits for a test company's processes to answer, and what it says when they did not. One that
 * stopped is seen at once (processes.ts); the wait is only for one that is still starting, on a PC that is busy.
 */
import { cpus, loadavg } from 'node:os'

const DEFAULT_SECONDS = 90
const NAME = 'ACB_KIT_WAIT'

/** `--wait` on a command, else ACB_KIT_WAIT, else the default. Throws on what is no number of seconds. */
export function setWait(given: string | true | undefined): void {
  if (given !== undefined) process.env[NAME] = String(given)
  waitMs()
}

export function waitMs(): number {
  const given = process.env[NAME]
  if (given === undefined || given === '') return DEFAULT_SECONDS * 1000
  if (!/^\d{1,4}$/.test(given) || Number(given) < 1 || Number(given) > 3600) throw new Error(`待つ秒数（--wait・${NAME}）は 1〜3600 の整数です（いま「${given}」）`)
  return Number(given) * 1000
}

/** Why a start may not have been in time: what the process wrote, how busy this PC is, and what to do. */
export function lateWords(ms: number, wrote: readonly string[] | null, busy: { load: number; cores: number } = { load: loadavg()[0], cores: cpus().length }): string {
  const crowded = busy.load > busy.cores
  return [
    ...(wrote === null ? [] : [wrote.length ? `起動の途中だったので、キットが止めました。最後に書いた物:\n${wrote.slice(-20).map(l => `    ${l}`).join('\n')}` : 'まだ何も書いていないうちに時間になり、キットが止めました']),
    `この PC の負荷は ${busy.load.toFixed(0)}（CPU ${busy.cores} 個）です。${crowded ? '混んでいるようです' : '負荷は高くありませんが、メモリが足りない時も遅くなります'}`,
    `空いてからやり直すか、待つ秒数を延ばしてください（例: --wait ${Math.min(3600, Math.ceil(ms / 1000) * 3)}）`,
  ].join('\n')
}
