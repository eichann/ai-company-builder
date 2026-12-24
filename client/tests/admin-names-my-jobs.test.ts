/** The admin console tells a member where to accept their 自動の仕事 in the app: it names the place the app's settings show. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SETTINGS_GROUPS } from '../src/features/settings/sections'

const root = fileURLToPath(new URL('../..', import.meta.url))

test('the way to 「自分の自動の仕事」 said by the admin console and the server is the app\'s own', () => {
  const group = SETTINGS_GROUPS.find(g => g.items.some(i => i.id === 'jobs'))!
  const way = `「設定」→「${group.label}」→「${group.items.find(i => i.id === 'jobs')!.label}」`
  assert.ok(readFileSync(join(root, 'admin/src/lib/jobs.ts'), 'utf8').includes(`APP_MY_JOBS = '${way}'`), way)
  assert.ok(readFileSync(join(root, 'server/src/services/jobs.ts'), 'utf8').includes(`${way}の「置き先を選んで引き受ける」`), way)
})
