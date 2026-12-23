/**
 * How deep a screen-test run is inside others. A test here starts `test-ui` (or Playwright with this config) itself, and
 * one that ends up starting its own file never stops: browsers pile up until the machine does. So every run of this
 * config, however it was started, says its depth to what it starts, and the third is refused.
 */
export const RUN_DEPTH = 'ACB_KIT_TEST_UI_DEPTH'
/** A run, and one started from a test of it. */
const DEEPEST = 2

/** Called as the config is read: by the run's own process, and again by each of its workers (its children: the same run). */
export function enterRun(env: Record<string, string | undefined>, pid: number, parent: number): void {
  const [depth, of] = (env[RUN_DEPTH] ?? '0:0').split(':').map(Number)
  if (of === pid || of === parent) return
  // A value that cannot be read is no reason to go on without counting.
  if (!(depth < DEEPEST)) throw new Error(`test-ui の中から test-ui が呼ばれ続けています（${depth + 1} 段目）。止めました。画面のテストが、自分を含むテストをもう一度起動していないか確かめてください`)
  env[RUN_DEPTH] = `${depth + 1}:${pid}`
}
