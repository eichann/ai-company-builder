// Reads a topic file (決定/<話題>.md, the README's shape) into rows. The file is the source: the screen only reads
// it, never keeps its own copy of the rules. Lines it does not understand are left out (never guessed).
window.readTopicFile = text => {
  const out = { name: '', rules: [], why: {}, retired: [], plans: [], dropped: [] }
  let section = ''
  for (const line of String(text).split('\n')) {
    if (line.startsWith('# ')) { out.name = line.slice(2).trim(); continue }
    if (line.startsWith('## ')) { section = line.slice(3).trim(); continue }
    if (!line.startsWith('- ')) continue
    const body = line.slice(2)
    if (section === '今の決まり') {
      const m = /^(D-\d{4}) (.+)（(守っているテスト：(.+?) › (.+)|テストなし（これから）|テストにしない（(.+)）)）$/.exec(body)
      if (!m) continue
      out.rules.push({
        id: m[1], text: m[2],
        test: m[4] ? { file: m[4], name: m[5] } : null,
        keep: m[4] ? 'tested' : m[6] ? 'none' : 'planned',
        noTestWhy: m[6] || null,
      })
    } else if (section === 'なぜ') {
      const r = /^(D-\d{4})（置き換え済み）(.+) — (D-\d{4}) を (D-\d{4}) で置き換えた（(.+?)・(.+?)）$/.exec(body)
      if (r) { out.retired.push({ id: r[1], text: r[2], by: r[4], at: r[5], change: r[6] }); continue }
      const m = /^(D-\d{4}) (.+)$/.exec(body)
      if (m) out.why[m[1]] = m[2]
    } else if (section === 'これから') out.plans.push(body)
    else if (section === '捨てた案') out.dropped.push(body)
  }
  return out
}
