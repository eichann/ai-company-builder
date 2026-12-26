/**
 * The compose file self-hosters run (docs/self-hosting) passes the api what the repository's own does: a setting written in
 * `.env` but missing there would do nothing, silently. (Until 2026-12-27 `MIN_APP_VERSION` and `APP_DOWNLOAD_URL` did.)
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..', '..')
const OWN = 'docker-compose.yml'
const PRODUCTION = 'docs/self-hosting/docker-compose.production.yml'
/** Not given to self-hosters: staging's practice services, the cloud runner (not offered yet), and the memory cap (`.env` does not set it in either). */
const NOT_THERE = /^(ACB_ALLOW_FAKE_UPSTREAMS|ACB_FAKE_\w+|CLOUD_RUNNER_\w+|NODE_OPTIONS)$/

/** One service's block, comments left out (no YAML parser in the server's dependencies). */
function service(file: string, name: string): string {
  const text = readFileSync(join(ROOT, file), 'utf8').split('\n').filter(l => !/^\s*#/.test(l)).join('\n')
  const block = new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, 'm').exec(text)
  if (!block) throw new Error(`${file}: no service ${name}`)
  return block[1]
}
const settings = (file: string) => new Map([...service(file, 'api').matchAll(/^ {6}- ([A-Z_]+)=(.*)$/gm)].map(m => [m[1], m[2]]))

describe('the self-hosting compose file', () => {
  it('passes the api every setting the repository’s own compose file does', () => {
    const [own, production] = [settings(OWN), settings(PRODUCTION)]
    expect(own.size).toBeGreaterThan(20)
    expect([...own.keys()].filter(k => !production.has(k) && !NOT_THERE.test(k))).toEqual([])
  })

  it('leaves the minimum app version and the download address unset unless `.env` sets them', () => {
    const production = settings(PRODUCTION)
    expect(production.get('MIN_APP_VERSION')).toBe('${MIN_APP_VERSION:-}')
    expect(production.get('APP_DOWNLOAD_URL')).toBe('${APP_DOWNLOAD_URL:-}')
  })

  for (const name of ['api', 'admin']) {
    it(`checks the ${name}'s health the way the repository's own does`, () => {
      const check = (file: string) => /^ {4}healthcheck:\n(?: {6}.*\n)+/m.exec(service(file, name))?.[0]
      expect(check(OWN)).toBeDefined()
      expect(check(PRODUCTION)).toBe(check(OWN))
    })
  }
})
