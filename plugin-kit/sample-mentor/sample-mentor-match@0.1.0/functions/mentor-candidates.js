// メンターの候補: 研修の依頼（必要な分野・時間）に合うメンターを点数順に3名まで出す。
// 決まり: 受けられる人だけ。分野が合えば 50 点、時間が足りれば 30 点（足りなければ空いている割合で）、評価 1 点につき 4 点。
// 同じ点数なら名前の順、それも同じなら記録の順（いつも同じ答えにするため）。理由に入れる分野は 40 文字まで。
function compute(input, rows) {
  const wanted = (input.skill || '').trim().slice(0, 40)
  const hours = typeof input.hours === 'number' ? input.hours : 0
  const scored = rows.mentor
    .filter(m => m.state === 'active')
    .map(m => {
      const skills = String(m.fields.skills || '').split('、').map(s => s.trim()).filter(Boolean)
      const free = typeof m.fields.hours_free === 'number' ? m.fields.hours_free : 0
      const rating = typeof m.fields.rating === 'number' ? m.fields.rating : 0
      const skillMatch = wanted !== '' && skills.includes(wanted)
      // 小数の誤差で 1 点落ちないよう、割合を丸めてから切り捨てる。
      const timeScore = hours <= 0 || free >= hours ? 30 : Math.floor(Math.round(30 * free / hours * 1e6) / 1e6)
      const score = (skillMatch ? 50 : 0) + timeScore + rating * 4
      const why = [
        skillMatch ? `${wanted}が得意` : `${wanted || '分野'}は専門外`,
        free >= hours ? `空き ${free} 時間` : `空きが ${free} 時間で足りない`,
        `評価 ${rating}`,
      ]
      return { mentor: m.id, score, reason: why.join('・'), title: m.title }
    })
    .sort((a, b) => b.score - a.score || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) || (a.mentor < b.mentor ? -1 : a.mentor > b.mentor ? 1 : 0))
  return { candidates: scored.slice(0, 3).map(({ mentor, score, reason }) => ({ mentor, score, reason })) }
}
