import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const KIT = fileURLToPath(new URL('..', import.meta.url))

/** Only lists the tests (`--list`): with the guard gone, this still starts no browser and no run inside a run. */
function listedAt(depth: string) {
  const { FORCE_COLOR: _color, ...env } = process.env
  const run = spawnSync('npx', ['playwright', 'test', '--config', 'ui-test/playwright.config.ts', '--project', 'smoke', '--list'], {
    cwd: KIT, encoding: 'utf8', timeout: 60_000,
    env: {
      ...env, ACB_KIT_TEST_UI_DEPTH: depth, ACB_KIT_SPECS: '', ACB_KIT_SHOTS: '', ACB_KIT_DEMO: '',
      ACB_KIT_PLUGIN: `${KIT}sample/sample-team-requests@0.1.0`, ACB_KIT_DATA: `${KIT}sample/sample-team-requests.sample.json`,
    },
  })
  return { status: run.status, said: run.stdout + run.stderr }
}

test('a screen test may start one screen-test run, and a run inside that one is refused: a test that starts itself cannot go on', () => {
  const second = listedAt('1:1')
  assert.equal(second.status, 0, second.said)
  const third = listedAt('2:1')
  assert.notEqual(third.status, 0, third.said)
  assert.match(third.said, /test-ui の中から test-ui が呼ばれ続けています/)
})
