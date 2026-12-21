// メンターの候補のタブ: 必要な分野と時間を入れて［候補を出す］を押すと、業務の関数（mentor_candidates）が点数順に出す。
// 計算は関数だけが行う（画面は値を渡して答えを並べるだけ）。名前は画面が読める一覧から引く。
const { el, errorText } = window.acbParts

async function load() {
  const app = document.getElementById('app')
  const count = await window.acb.call('records.count', { type: 'mentor', state: ['active'] })
  app.setAttribute('aria-busy', 'false')
  const skill = el('input', { class: 'acb-input', id: 'skill', 'aria-label': '必要な分野', value: '営業研修' })
  const hours = el('input', { class: 'acb-input', id: 'hours', type: 'number', min: '0', 'aria-label': '必要な時間', value: '6' })
  const result = el('section', { id: 'result', 'aria-live': 'polite' })
  app.replaceChildren(
    el('h1', { class: 'acb-title' }, 'メンターの候補'),
    el('p', { class: 'acb-muted' }, '研修の依頼に合うメンターを、決まったルールで点数の高い順に3名まで出します。'),
    el('p', { class: 'acb-muted' }, count.ok && typeof count.data.total === 'number' ? `受けられるメンター ${count.data.total} 人` : '受けられるメンターの人数を出せませんでした'),
    el('div', { class: 'acb-row' },
      el('label', {}, '必要な分野 ', skill),
      el('label', {}, '必要な時間 ', hours),
      el('button', { class: 'acb-button', onclick: () => suggest(skill.value, Number(hours.value), result) }, '候補を出す')),
    result)
}

async function suggest(skill, hours, result) {
  const answer = await window.acb.call('compute.run', { name: 'mentor_candidates', input: { skill, hours: Number.isFinite(hours) ? hours : 0 } })
  if (!answer.ok) {
    // A function that could not answer is the plugin's to fix; say so plainly (its own message is for the FDE).
    const text = answer.error.code === 'COMPUTE_FAILED' ? '候補を出せませんでした。管理者に相談してください' : errorText(answer)
    result.replaceChildren(el('p', { class: 'acb-error', role: 'alert' }, text))
    return
  }
  const { candidates } = answer.data.answer
  // Each candidate's name from its own record (at most three).
  const got = await Promise.all(candidates.map(c => window.acb.call('records.get', { recordId: c.mentor })))
  const names = new Map(got.flatMap(g => (g.ok ? [[g.data.record.id, g.data.record.title]] : [])))
  if (candidates.length === 0) { result.replaceChildren(el('p', { class: 'acb-muted' }, '受けられるメンターがいません')); return }
  result.replaceChildren(el('ol', { class: 'acb-list' }, candidates.map(c =>
    el('li', { class: 'acb-card', 'data-record': c.mentor },
      el('div', { class: 'acb-row' }, el('strong', {}, names.get(c.mentor) ?? 'メンター'), el('span', { class: 'acb-chip' }, `${c.score} 点`)),
      el('span', { class: 'acb-muted' }, c.reason)))))
}

window.acb.ready.then(load)
