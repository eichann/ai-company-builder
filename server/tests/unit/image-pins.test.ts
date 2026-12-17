/**
 * Every outside image the server, the admin console and the compose files start from is pinned by digest
 * (audit 2026-12-05 中19, owner decision 2026-12-14): a tag can be moved under us, a digest cannot. Dependabot
 * proposes new digests (`.github/dependabot.yml`, docker / docker-compose), so a pin is updated, never left stale.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..', '..')
const DOCKERFILES = ['server/Dockerfile', 'admin/Dockerfile']
const COMPOSE_FILES = ['docker-compose.yml', 'staging/compose.yml', 'docs/self-hosting/docker-compose.production.yml']
const PINNED = /^[^\s@]+:[^\s@]+@sha256:[0-9a-f]{64}$/

/**
 * `FROM <image> [AS name]` lines, minus stages built from an earlier stage of the same file. A pin must be written
 * on the FROM line itself: `FROM ${BASE}` reads as `${BASE}` and fails, whatever the ARG's default.
 */
function baseImages(text: string): string[] {
  const stages = new Set<string>()
  const images: string[] = []
  for (const line of text.split('\n')) {
    const m = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line.trim())
    if (!m) continue
    if (!stages.has(m[1])) images.push(m[1])
    if (m[2]) stages.add(m[2])
  }
  return images
}

/** Every `image` key, block or flow style, quoted or not (no YAML parser in the server's dependencies). */
function composeImages(text: string): string[] {
  const uncommented = text.replace(/(^|\s)#.*$/gm, '$1')
  return [...uncommented.matchAll(/(?:^|[\s{,])["']?image["']?\s*:\s*["']?([^"'\s,}#]+)/gm)].map(m => m[1])
}

describe('outside images are pinned by digest', () => {
  for (const file of DOCKERFILES) {
    it(file, () => {
      const images = baseImages(readFileSync(join(ROOT, file), 'utf8'))
      expect(images.length).toBeGreaterThan(0)
      for (const image of images) expect(image, `${file}: ${image}`).toMatch(PINNED)
    })
  }
  for (const file of COMPOSE_FILES) {
    it(file, () => {
      // An image built here (`build:`) has no `image:` line; every image pulled from outside must be pinned.
      for (const image of composeImages(readFileSync(join(ROOT, file), 'utf8'))) expect(image, `${file}: ${image}`).toMatch(PINNED)
    })
  }
  it('the reading finds what it should', () => {
    expect(baseImages('FROM node:20 AS deps\nFROM deps AS build\nFROM --platform=linux/amd64 x:1@sha256:' + 'a'.repeat(64))).toEqual(['node:20', 'x:1@sha256:' + 'a'.repeat(64)])
    expect(baseImages('ARG BASE=node:20@sha256:' + 'a'.repeat(64) + '\nFROM ${BASE}')).toEqual(['${BASE}'])
    expect(composeImages('  web:\n    image: caddy:2\n    image: "h:1"\n  "image": q:3\n  x: { image: f:4, ports: [] }\n  # image: c:5\n'))
      .toEqual(['caddy:2', 'h:1', 'q:3', 'f:4'])
  })
})
