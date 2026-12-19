/**
 * acb-kit: the FDE's commands for a business plugin.
 *
 *   acb-kit create <id> [--label 名前] [--dir .]      a new plugin <id>@0.1.0 and <id>.sample.json from the sample
 *   acb-kit check <version folder> [--data f] [--json] [--strict] [--github] [--waivers f]
 *                                                    (warnings accepted in writing: acb-kit.waivers.json, waivers.ts)
 *   acb-kit preview <version folder> --data f [--serve] [--port n]
 *   acb-kit test-ui <version folder> --data f [--specs dir]
 *   acb-kit sync-parts <version folder>                copy the kit's screen parts into ui/ again
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFolder, type Finding } from './checker'
import { createPlugin, syncParts } from './create'
import { loadPlugin } from './load'
import { renderPreview } from './preview'
import { startPreviewServer } from './preview-server'
import { WAIVERS_FILE, applyWaiverFile, waiversPathFor, type Waived } from './waivers'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv: string[]): { pos: string[]; flags: Record<string, string | true> } {
  const pos: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { pos.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--') && ['data', 'dir', 'label', 'port', 'specs', 'waivers'].includes(key)) { flags[key] = next; i++ } else flags[key] = true
  }
  return { pos, flags }
}

/**
 * The sample beside the folder when `--data` is not given: the version's own (`<id>@<version>.sample.json`, kept with
 * a released version so it keeps passing after the current sample moves on), else the current one (`<id>.sample.json`).
 */
function dataFor(dir: string, given: string | true | undefined): string | null {
  if (typeof given === 'string') return given
  const folder = dir.replace(/\/+$/, '').split('/').pop() ?? ''
  const id = folder.split('@')[0]
  for (const name of [`${folder}.sample.json`, `${id}.sample.json`]) {
    const beside = join(dirname(resolve(dir)), name)
    if (existsSync(beside)) return beside
  }
  return null
}

const MARK: Record<Finding['severity'], string> = { error: '✗ 直す', warning: '! 確かめる', info: '・ 参考' }

function printFindings(dir: string, findings: Finding[], github: boolean): void {
  for (const sev of ['error', 'warning', 'info'] as const) {
    for (const f of findings.filter(x => x.severity === sev)) {
      console.log(`${MARK[sev]} [${f.rule}] ${f.where}\n    ${f.message}`)
      if (github && sev !== 'info') {
        const file = f.rule === 'waiver' ? WAIVERS_FILE
          : /^(?:plugin\.yaml|types\/|steps\/|ui\/)/.test(f.where) ? `${dir.replace(/\/+$/, '')}/${f.where.split(/[: ]/)[0]}` : dir
        console.log(`::${sev === 'error' ? 'error' : 'warning'} file=${file},title=acb-kit ${f.rule}::${f.message.replace(/\n/g, ' ')}`)
      }
    }
  }
}

/** Waived warnings stay visible on every run, with the reason written for them. */
function printWaived(waived: Waived[], github: boolean): void {
  for (const { finding: f, reason } of waived) {
    console.log(`○ 理由を書いて通す [${f.rule}] ${f.where}\n    ${f.message}\n    理由: ${reason}`)
    if (github) console.log(`::notice title=acb-kit ${f.rule}（理由を書いて通す）::${f.where}: ${reason.replace(/\n/g, ' ')}`)
  }
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2)
  const { pos, flags } = parseArgs(rest)
  switch (cmd) {
    case 'create': {
      if (!pos[0]) { console.error('使い方: acb-kit create <id> [--label 名前] [--dir .]'); return 2 }
      const made = createPlugin(pos[0], typeof flags.label === 'string' ? flags.label : pos[0], typeof flags.dir === 'string' ? flags.dir : '.')
      console.log(`作りました: ${made.dir}\n見本の会社: ${made.data}\n次は acb-kit check ${made.dir}`)
      return 0
    }
    case 'check': {
      if (!pos[0]) { console.error('使い方: acb-kit check <版のフォルダ> [--data 見本.json]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      const r = checkFolder(pos[0], data)
      const waiverPath = typeof flags.waivers === 'string' ? flags.waivers : waiversPathFor(pos[0])
      let findings = r.findings
      let waived: Waived[] = []
      if (waiverPath) ({ findings, waived } = applyWaiverFile(waiverPath, r.pkg.folderName, r.findings))
      if (flags.json) { console.log(JSON.stringify({ findings, waived, fingerprint: r.fingerprint }, null, 2)) } else {
        printFindings(pos[0], findings, flags.github === true)
        printWaived(waived, flags.github === true)
        const errors = findings.filter(f => f.severity === 'error').length
        const warnings = findings.filter(f => f.severity === 'warning').length
        console.log(`\n${r.pkg.folderName}: 直すところ ${errors} / 確かめるところ ${warnings}${waived.length ? ` / 理由を書いて通したもの ${waived.length}` : ''}${data ? '' : '（見本データなし: 役割は確かめていません）'}`)
        if (r.fingerprint && r.manifest) console.log(`指紋（fingerprint v2）: ${r.fingerprint}\n運用担当の plugins.lock の行: <このリポジトリ> ${r.manifest.id}@${r.manifest.version} ${r.fingerprint}`)
      }
      const failing = findings.filter(f => f.severity === 'error' || (flags.strict && f.severity === 'warning'))
      return failing.length > 0 ? 1 : 0
    }
    case 'preview': {
      if (!pos[0]) { console.error('使い方: acb-kit preview <版のフォルダ> [--data 見本.json] [--serve]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const loaded = loadPlugin(pos[0], data)
      console.log(renderPreview(loaded.world))
      if (!flags.serve) return 0
      const s = await startPreviewServer(loaded, { port: typeof flags.port === 'string' ? Number(flags.port) : 4590 })
      console.log(`\n画面の下見: ${s.url}/  （止めるときは Ctrl+C）`)
      await new Promise<void>(resolve => process.once('SIGINT', () => resolve()))
      await s.close()
      return 0
    }
    case 'test-ui': {
      if (!pos[0]) { console.error('使い方: acb-kit test-ui <版のフォルダ> [--data 見本.json] [--specs フォルダ]'); return 2 }
      const data = dataFor(pos[0], flags.data)
      if (!data) { console.error('見本データ（<id>.sample.json）が要ります: --data で渡してください'); return 2 }
      const cli = createRequire(join(KIT, 'package.json')).resolve('@playwright/test/cli')
      const r = spawnSync(process.execPath, [cli, 'test', '--config', join(KIT, 'ui-test', 'playwright.config.ts')], {
        stdio: 'inherit',
        env: { ...process.env, ACB_KIT_PLUGIN: resolve(pos[0]), ACB_KIT_DATA: resolve(data), ...(typeof flags.specs === 'string' ? { ACB_KIT_SPECS: resolve(flags.specs) } : {}) },
      })
      return r.status ?? 1
    }
    case 'sync-parts': {
      if (!pos[0]) { console.error('使い方: acb-kit sync-parts <版のフォルダ>'); return 2 }
      console.log(syncParts(pos[0]).join('\n'))
      return 0
    }
    default:
      console.log('acb-kit create | check | preview | test-ui | sync-parts（くわしくは plugin-kit/src/cli.ts の先頭）')
      return cmd ? 2 : 0
  }
}

main().then(code => { process.exitCode = code }, err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1 })
