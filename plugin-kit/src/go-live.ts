/**
 * `acb-kit go-live <version folder> [browser.yaml...]`: what has to be done before the business plugin is used for real,
 * and by whom, read from what the FDE made (browser design 12-22: the AI tells the admin what to do for production). Only
 * a list: the kit changes nothing in a company, and each item is done in ACB by the person named.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { browserSkillWriteLine, parseBrowserSkillDeclaration, BROWSER_SKILL_PROBLEM_WORDS } from '../../shared/core/browser-skill'
import { parsePluginManifest } from '../../shared/core/plugin-manifest'

export type GoLiveWho = 'オーナーか管理者' | '管理者' | 'FDE と業務を知っている人'
export interface GoLiveItem {
  who: GoLiveWho
  /** What to do, one plain sentence. */
  what: string
  /** Details under it (a Skill's write targets, say). */
  details: string[]
}
export type GoLiveList = { ok: true; items: GoLiveItem[] } | { ok: false; problems: string[] }

/** A host only a sample site uses (`*.acb-twin.test`, or any `.test`): never one to allow for production. */
const isSampleHost = (host: string) => /\.test$/i.test(host)

/** The list from the plugin's `plugin.yaml` text and each browser Skill's `browser.yaml` text (with a name to say it by). */
export function goLiveList(manifestText: string, skills: ReadonlyArray<{ name: string; text: string }>): GoLiveList {
  const parsed = parsePluginManifest(manifestText)
  if (!parsed.ok) return { ok: false, problems: parsed.errors.map(e => `plugin.yaml：${e}`) }
  const m = parsed.value
  if (m.role !== 'business') return { ok: false, problems: ['業務のプラグインの版のフォルダを渡してください（つなぎ先のプラグインではなく）。'] }
  const items: GoLiveItem[] = [{ who: 'オーナーか管理者', what: `業務プラグイン「${m.label}」（版 ${m.version}）を、会社で使えるようにします。`, details: [] }]
  if (m.uses) {
    items.push({
      who: '管理者',
      what: `つなぎ先「${m.uses.connector.id}」（版 ${m.uses.connector.minVersion} 以上）を会社に入れ、その鍵を ACB の鍵の中継に登録します。`,
      details: ['鍵は ACB の中継だけに置きます。担当者の PC には置きません。'],
    })
  }
  const problems: string[] = []
  for (const s of skills) {
    const d = parseBrowserSkillDeclaration(s.text)
    if (!d.ok) { problems.push(`${s.name}：${BROWSER_SKILL_PROBLEM_WORDS[d.problem]}`); continue }
    const host = d.declaration.domain
    if (isSampleHost(host)) {
      items.push({
        who: 'FDE と業務を知っている人',
        what: `${s.name} は見本のサイトの手順です。本番の前に、業務を知っている人が本物のサイトで1回記録して、手順書を作り直します。`,
        details: ['記録は、管理者が登録したサイトで、その人の PC の ACB から行います。'],
      })
      continue
    }
    items.push({ who: '管理者', what: `サイト「${host}」を、ブラウザの操作に使ってよいサイトとして登録します。`, details: [] })
    items.push({
      who: 'オーナーか管理者',
      what: `${s.name} の手順書を、「Skill の承認」で確かめて承認します。`,
      details: d.declaration.writes.map(browserSkillWriteLine),
    })
  }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, items }
}

/** The command: the plugin folder's `plugin.yaml`, then each given `browser.yaml`. */
export function goLiveCommand(pos: string[]): number {
  const [dir, ...skillFiles] = pos
  if (!dir) { console.error('使い方: acb-kit go-live <版のフォルダ> [browser.yaml ...]'); return 2 }
  const r = goLiveList(readFileSync(join(dir, 'plugin.yaml'), 'utf8'), skillFiles.map(f => ({ name: f, text: readFileSync(f, 'utf8') })))
  if (!r.ok) { for (const p of r.problems) console.error(`✗ ${p}`); return 1 }
  console.log('本番で使う前にやること（ACB の中で、書いてある人が行います）：')
  r.items.forEach((it, i) => {
    console.log(`${i + 1}. 【${it.who}】${it.what}`)
    for (const d of it.details) console.log(`     ・${d}`)
  })
  return 0
}
