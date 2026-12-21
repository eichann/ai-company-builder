// ④ 台本: 台本そのものを紙の形で読む。文字を押すとその場で直せる。相談の AI が直した行には印がつく。
// A part of the script is one field of the record, one line per item: 「# 章の題」「Q 質問」「- 補足」「> 見ている人への問いかけ」.
(() => {
  const { el, choice, day } = window.show
  const PARTS = [
    { field: 'script_open', action: 'edit_open', bar: 'オープニング（3分）' }, { field: 'script_1', action: 'edit_1', bar: '本編（25分）' },
    { field: 'script_2', action: 'edit_2' }, { field: 'script_3', action: 'edit_3' }, { field: 'script_close', action: 'edit_close', bar: 'エンディング（2分）' },
  ]
  const MARKS = { '# ': 'chapter', 'Q ': 'question', '- ': 'note', '> ': 'hook' }
  const lineOf = raw => { const kind = MARKS[raw.slice(0, 2)]; return kind ? { kind, mark: raw.slice(0, 2), text: raw.slice(2) } : { kind: 'plain', mark: '', text: raw } }

  /** One line; while the script can be edited, pressing its words edits them where they are (Enter or leaving saves, Esc undoes). */
  function line(ctx, part, raw, i, no, before) {
    const { kind, mark, text } = lineOf(raw)
    const words = el('span', { class: 'line-text' }, text)
    if (ctx.canEdit) {
      words.setAttribute('contenteditable', 'plaintext-only')
      words.setAttribute('role', 'textbox')
      words.setAttribute('aria-label', `${text}（押すと直せます）`)
      words.spellcheck = false
      words.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); words.blur() }
        if (e.key === 'Escape') { words.textContent = text; words.blur() }
      })
      words.addEventListener('blur', () => {
        const now = words.textContent.replace(/\s*\n\s*/g, ' ').trim()
        // An emptied line keeps its words: a line is not removed by accident.
        if (now === '' || now === text) { words.textContent = text; setTimeout(ctx.redraw); return }
        ctx.editLine(part, i, raw, mark + now)
      })
    }
    return el('div', { class: `line line-${kind}`, 'data-ai': before !== undefined },
      kind === 'question' ? el('b', { class: 'q-no' }, `Q${no}.`) : null, words,
      before !== undefined ? el('span', { class: 'ai-mark' }, el('b', {}, 'AI が直しました'), before ? `　前：${lineOf(before).text}` : '　新しい行') : null)
  }

  window.show.stage({
    state: 'script', no: '④', label: '台本', step: 'script_write', fields: ['topic', 'guest', ...PARTS.map(p => p.field)], shapes: [],
    start: 'AI に台本を書いてもらう', again: 'もう一度、AI に台本を書いてもらう（いまの台本は書き直されます）',
    next: { what: '収録で使う台本を、紙の形で読みながら仕上げます。文字を押すと、その場で直せます。', ai: ['企画と出演者の情報を読み直す', '質問の流れを組み立てる', '台本を書く'], you: ['台本を読んで直す', '確かめて出演者に送る'] },
    render(outer) {
      const { record, open, mode } = outer
      const f = record.fields
      if (!PARTS.some(p => f[p.field])) return mode === 'done' ? [el('p', { class: 'acb-muted' }, 'この収録の台本は、ここには残っていません。')] : []
      // Once it is on its way to be sent, what was read is what goes: the words are fixed until that is settled.
      const ctx = { ...outer, canEdit: record.state === 'script' && (!outer.going || (!!open && open.kind === 'ask')) }
      ctx.editLine = (part, i, was, now) => outer.edit(part.action, part.field, text => {
        const lines = String(text || '').split('\n')
        // Someone else (or the AI) changed this line meanwhile: say so rather than write over it.
        if (lines[i] !== was) return null
        lines[i] = now
        return lines.join('\n')
      }, lineOf(now).text)
      let no = 0
      const date = day(f.record_date)
      return [
        el('div', { class: 'script-bar' },
          el('p', { class: 'acb-muted' }, ctx.canEdit ? '文字を押すと、その場で直せます（Enter で決まり、Esc でやめる）。' : record.state === 'ready' ? '出演者に送った台本です。' : 'いまは直せません。'),
          open && open.kind === 'ask' ? open.choices.map(c => choice(ctx, c.id)) : null,
          open && open.kind === 'confirm' && !outer.unsure ? el('button', { class: 'acb-button', 'data-primary': true, onclick: () => ctx.confirm() }, '確かめて送る') : null),
        open ? el('p', { class: 'script-ask', 'aria-live': 'polite' }, open.kind === 'ask' ? open.question : outer.unsure ? '送れたかどうか確かめています。分かるまで先へ進みません。' : '宛先と中身は、本体の確かめの窓で見てから送ります。') : null,
        el('article', { class: 'paper', 'aria-label': '台本' },
          el('header', {}, el('p', {}, `${record.title}　収録台本`), el('h3', {}, f.topic || ''), el('p', { class: 'paper-guest' }, `ゲスト：${f.guest || ''}さん${f.guest_title ? `（${f.guest_title}）` : ''}`), el('p', { class: 'paper-when' }, [date ? `収録 ${date.text}` : '', f.studio || ''].filter(Boolean).join('　'))),
          PARTS.map(part => {
            const edits = ctx.edits.get(part.field)
            return f[part.field] ? el('section', { class: 'part', 'data-part': part.field }, part.bar ? el('div', { class: 'bar' }, part.bar) : null,
              String(f[part.field]).split('\n').map((raw, i) => line(ctx, part, raw, i, raw.startsWith('Q ') ? ++no : 0, edits && edits.has(raw) ? edits.get(raw) : undefined))) : null
          }),
          el('footer', {}, '※質問の順番は、当日の話の流れで変わることがあります。')),
      ]
    },
  })
})()
