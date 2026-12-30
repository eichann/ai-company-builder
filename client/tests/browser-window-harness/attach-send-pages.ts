// Practice pages of tests/browser-attach-send-electron.test.ts: one page per way a site takes a file in and sends it,
// fictional and about the shape only. The app knows none of them.

export const PAGE_HOST = 'op.test'

export interface Shape {
  /** What makes the page send: the file going in, or `go()` after it. */
  send: 'by-itself' | 'go'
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
  const all: Record<string, () => Shape> = {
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

export const SHAPES = ['form', 'on-select', 'hidden-field', 'renamed', 'clears-field', 'two-empty']

export const page = (name: string): string => {
  const s = shapes(name)
  return `<!doctype html><meta charset="utf-8"><title>${name}</title><body>${s.html}<script>${s.script}</script>`
}
