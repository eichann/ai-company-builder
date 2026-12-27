/**
 * `acb-kit browser replica|try <site folder> [--skill browser.yaml] [--values values.json] [--out dir] [--words-ok] [--press]`
 * (browser design 12-22 §4). The site folder holds `site.yaml`, the Skill's `browser.yaml` (not needed when every page is
 * only read) and a values file of the sample
 * company. `replica` writes the sample's pages under `.acb-kit/sites/<name>/` (never into a plugin package); first it lists
 * every word the pages will show, and writes only with `--words-ok` (a name may hide in a heading).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { buildReplica, replicaPageProblem } from './replica'
import { readSiteShape, siteExpired, siteWords, SITE_FILE, type SiteValues } from './site'
import { tryBrowserStep } from './try'

const USAGE = '使い方: acb-kit browser replica|try <見本のサイトのフォルダ> [--skill browser.yaml] [--values 値.json] [--out フォルダ] [--words-ok] [--press]'
const today = () => new Date().toISOString().slice(0, 10)

export async function browserCommand(pos: string[], flags: Record<string, string | true>): Promise<number> {
  const [sub, dir] = pos
  if ((sub !== 'replica' && sub !== 'try') || !dir) { console.error(USAGE); return 2 }
  const folder = resolve(dir)
  const read = readSiteShape(readFileSync(join(folder, SITE_FILE), 'utf8'))
  if (!read.ok) { for (const p of read.problems) console.error(`✗ ${p}`); return 1 }
  const site = read.site
  if (siteExpired(site, today())) { console.error('✗ 元の記録の期限が過ぎた見本です。新しい記録から作り直してください。'); return 1 }
  const skillPath = typeof flags.skill === 'string' ? resolve(flags.skill) : join(folder, 'browser.yaml')
  const readOnly = site.pages.every(p => p.kind === 'read')
  if (!existsSync(skillPath) && !(readOnly && typeof flags.skill !== 'string')) { console.error(`✗ ${skillPath} がありません（承認済みの browser.yaml を --skill で渡してください）。`); return 1 }
  const skillText = existsSync(skillPath) ? readFileSync(skillPath, 'utf8') : null
  console.log(`見本の画面：${site.label}（${site.from === 'hearing' ? '聞き取りから作った形。本番には使えません' : `記録から。${site.expires} まで`}）`)
  const valuesPath = typeof flags.values === 'string' ? resolve(flags.values) : join(folder, 'values.sample.json')
  const values = existsSync(valuesPath) ? JSON.parse(readFileSync(valuesPath, 'utf8')) as SiteValues : {}
  if (sub === 'replica') {
    const built = buildReplica(site, skillText, values)
    if (!built.ok) { for (const p of built.problems) console.error(`✗ ${p}`); return 1 }
    console.log('見本の画面に出る言葉（お客さんや人の名前・業務の中身が入っていないか確かめてください）：')
    for (const w of siteWords(site)) console.log(`  ・${w}`)
    if (flags['words-ok'] !== true) { console.log('確かめたら --words-ok をつけてもう一度。'); return 2 }
    const out = typeof flags.out === 'string' ? resolve(flags.out) : resolve('.acb-kit', 'sites', basename(folder))
    for (const p of built.pages) {
      const problem = replicaPageProblem(p.html, site.host)
      if (problem) { console.error(`✗ ${p.path}：${problem}`); return 1 }
      const file = join(out, p.path === '/' ? 'index.html' : `${p.path.replace(/^\//, '').replace(/\//g, '__')}.html`)
      mkdirSync(out, { recursive: true })
      writeFileSync(file, p.html)
      console.log(file)
    }
    return 0
  }
  const r = await tryBrowserStep({ site, skillText, values, press: flags.press === true, today: today() })
  for (const c of r.cards) {
    console.log(`\n［送る前のカード］${c.page}`)
    for (const l of c.lines) console.log(`  ${l.heading}：${l.value}`)
    if (c.fixed > 0) console.log(`  決まった値 ${c.fixed} 項目`)
  }
  console.log('')
  for (const l of r.log) console.log(`・ ${l}`)
  if (r.numbers.length > 0) console.log(`見本の番号：${r.numbers.join('、')}`)
  for (const l of r.notYet) console.log(`！ ${l}`)
  if (r.outside > 0) console.log(`ほかのサイトへの通信 ${r.outside} 件は断りました。`)
  console.log('（操作は値を順に入れる再生です。窓の守りは本物のアプリでだけ確かめられます）')
  return r.ok ? 0 : 1
}
