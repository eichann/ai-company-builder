// Practice pages of tests/browser-attach-send-electron.test.ts: one page per way a site takes a file in and sends it,
// fictional and about the shape only. The app knows none of them.

export const PAGE_HOST = 'op.test'

export interface Shape {
  /** What makes the page send: the file going in, or `go()` after it. */
  send: 'by-itself' | 'go'
  /** What the file is put to: the file field (default), the page's button, or the middle of `#drop`. */
  to?: 'button' | 'drop'
  html: string
  script: string
}

const HELPERS = `
  const form = (...pairs) => { const f = new FormData(); for (const [n, v, as] of pairs) as ? f.append(n, v, as) : f.append(n, v); return f }
  const post = (url, body) => fetch(url, { method: 'POST', body }).catch(() => {})
`

const FIELD = '<input type="file" name="doc" aria-label="書類">'

/** A page whose field sends by itself: `run` is the body of the change listener, `file` the chosen file. */
const onChoose = (run: string, html = FIELD): Shape => ({
  send: 'by-itself', html,
  script: `document.querySelector('input[type=file]').addEventListener('change', e => { const input = e.target, file = input.files[0]; if (!file) return; ${run} })`,
})

export function shapes(name: string): Shape {
  const u = `/u/${name}`
  const PICK = '<button type="button" id="pick">ファイルを選ぶ</button>'
  const ZONE = '<div id="drop" style="width:320px;height:160px;border:1px dashed">ここにファイルを置く</div>'
  const onPick = (run: string, html = PICK): Shape => ({
    send: 'by-itself', to: 'button', html,
    script: `document.getElementById('pick').addEventListener('click', () => { ${run} }); document.querySelector('input[type=file]')?.addEventListener('change', e => post('${u}', form(['doc', e.target.files[0]])))`,
  })
  const onDrop = (run: string): Shape => ({
    send: 'by-itself', to: 'drop', html: ZONE,
    script: `const zone = document.getElementById('drop'); zone.addEventListener('dragover', e => e.preventDefault()); zone.addEventListener('drop', e => { e.preventDefault(); const file = e.dataTransfer.files[0]; ${run} })`,
  })
  const all: Record<string, () => Shape> = {
    // A button that opens a chooser: for a hidden field of the page, or for one the script makes and never shows.
    // Listened to from the script: inside an `onchange` attribute, `form` would be the input's own property.
    chooser: () => onPick("document.querySelector('input[type=file]').click()", `${PICK}<input type="file" name="doc" style="display:none">`),
    'chooser-made': () => onPick(`const input = document.createElement('input'); input.type = 'file'; input.onchange = () => post('${u}', form(['doc', input.files[0]])); input.click()`),
    'chooser-stopped': () => onPick(`setTimeout(() => { const input = document.createElement('input'); input.type = 'file'; input.onchange = () => post('${u}', form(['doc', input.files[0]])); input.click() }, 800)`),
    drop: () => onDrop(`post('${u}', form(['doc', file]))`),
    'button-without-chooser': () => onPick(''),
    // A zone that keeps the last file dropped, sent afterwards: the second put there is the one that goes.
    'drop-again': () => ({
      ...onDrop('window.kept = file'), send: 'go',
      script: `${onDrop('window.kept = file').script}; window.go = () => post('${u}', form(['doc', window.kept]))`,
    }),
    form: () => ({
      send: 'go',
      html: `<form method="post" enctype="multipart/form-data" action="${u}"><input name="note" value="memo" aria-label="メモ">${FIELD}<button>送る</button></form>`,
      script: 'window.go = () => document.querySelector("form").requestSubmit()',
    }),
    'on-select': () => onChoose(`post('${u}', form(['doc', file]))`),
    'hidden-field': () => onChoose(`post('${u}', form(['doc', file]))`, '<label>書類を選ぶ<input type="file" name="doc" style="display:none"></label>'),
    renamed: () => onChoose(`post('${u}', form(['attachment_main', file, 'upload-123.dat']))`),
    'clears-field': () => onChoose(`post('${u}', form(['doc', file])); input.value = ''`),
    // Nothing to choose between is the condition of filling a renamed field: here there is.
    'two-empty': () => onChoose(`post('${u}', form(['a', file], ['b', file]))`),
  }
  const made = all[name]
  if (!made) throw new Error(`no such shape: ${name}`)
  const shape = made()
  return { ...shape, script: `${HELPERS}\n${shape.script}` }
}

export const SHAPES = ['form', 'on-select', 'hidden-field', 'renamed', 'clears-field', 'two-empty', 'chooser', 'chooser-made', 'drop', 'drop-again', 'button-without-chooser', 'chooser-stopped']

export const page = (name: string): string => {
  const s = shapes(name)
  return `<!doctype html><meta charset="utf-8"><title>${name}</title><body>${s.html}<script>${s.script}</script>`
}
