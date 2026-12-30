// Practice pages of tests/browser-attach-shapes-electron.test.ts: one page per way a site takes a file in and sends it.
// Fictional, and about the shape only. Each page keeps `log` (what it was told back) and, where nothing sends by itself,
// `go()`.

/** The host the window operates, and the other one a page may send its file to. */
export const PAGE_HOST = 'op.test'
export const STORE_HOST = 'files.test'

export interface Shape {
  /** How the file gets into the page: into a field, by the page's own 「選ぶ」 button, or dropped on a box. */
  put: 'field' | 'chooser' | 'drop'
  /** What makes the page send: the file going in, or `go()` after it. */
  send: 'by-itself' | 'go'
  html: string
  script: string
}

const HELPERS = `
  window.log = []
  const said = s => { log.push([s, Date.now()]) }
  const answer = p => p.then(async r => said('answered ' + r.status + ' ' + (await r.text()).slice(0, 40)), () => said('failed'))
  const post = (url, body, more) => answer(fetch(url, { method: 'POST', body, ...more }))
  const put = (url, body) => answer(fetch(url, { method: 'PUT', body }))
  const form = (...pairs) => { const f = new FormData(); for (const [n, v, as] of pairs) as ? f.append(n, v, as) : f.append(n, v); return f }
  const json = (url, value) => post(url, JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
`

const FIELD = '<input type="file" name="doc" aria-label="書類">'

/** A page whose field sends by itself: `run` is the body of the change listener, `file` the chosen file. */
const onChoose = (run: string, html = FIELD): Shape => ({
  put: 'field', send: 'by-itself', html,
  script: `document.querySelector('input[type=file]').addEventListener('change', async e => { const input = e.target, file = input.files[0]; if (!file) return; ${run} })`,
})

export function shapes(name: string): Shape {
  const u = `/u/${name}`
  const store = `https://${STORE_HOST}/u/${name}`
  const all: Record<string, () => Shape> = {
    // ── The shapes the design expects to pass ──
    form: () => ({
      put: 'field', send: 'go',
      html: `<form method="post" enctype="multipart/form-data" action="${u}"><input name="note" value="memo" aria-label="メモ">${FIELD}<button>送る</button></form>`,
      script: 'window.go = () => document.querySelector("form").requestSubmit()',
    }),
    'on-select': () => onChoose(`post('${u}', form(['doc', file]))`),
    'on-select-progress': () => onChoose(`
      const x = new XMLHttpRequest()
      x.upload.onloadstart = () => said('upload start')
      x.upload.onprogress = e => said('upload progress ' + (e.lengthComputable && e.loaded === e.total ? 'all' : 'part'))
      x.upload.onload = () => said('upload load')
      x.onload = () => said('answered ' + x.status + ' ' + x.responseText.slice(0, 40))
      x.onerror = () => said('failed')
      x.open('POST', '${u}'); x.send(form(['doc', file]))`),
    renamed: () => onChoose(`post('${u}', form(['attachment_main', file, 'upload-123.dat']))`),
    'raw-put': () => onChoose(`put('${u}', file)`),
    'raw-xhr': () => onChoose(`const x = new XMLHttpRequest(); x.onload = () => said('answered ' + x.status); x.onerror = () => said('failed'); x.open('PUT', '${u}'); x.send(file)`),
    'raw-buffer': () => onChoose(`put('${u}', await file.arrayBuffer())`),
    'other-host-put': () => onChoose(`put('${store}', file)`),
    'other-host-post': () => onChoose(`post('${store}', form(['key', 'k/1'], ['policy', 'p'], ['file', file]))`),
    'chooser-detached': () => ({
      put: 'chooser', send: 'by-itself', html: '<button id="pick" type="button">選ぶ</button>',
      script: `document.getElementById('pick').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.onchange = () => post('${u}', form(['doc', i.files[0]])); i.click() }`,
    }),
    'chooser-hidden': () => ({
      put: 'chooser', send: 'by-itself', html: '<input type="file" id="h" style="display:none"><button id="pick" type="button">選ぶ</button>',
      script: `const h = document.getElementById('h'); h.onchange = () => post('${u}', form(['doc', h.files[0]])); document.getElementById('pick').onclick = () => h.click()`,
    }),
    'hidden-field': () => onChoose(`post('${u}', form(['doc', file]))`, '<label>書類を選ぶ<input type="file" name="doc" style="display:none"></label>'),
    'nameless-field': () => onChoose(`post('${u}', form(['doc', file]))`, '<input type="file" aria-label="書類">'),
    'drop-zone': () => ({
      put: 'drop', send: 'by-itself', html: '<div id="drop" style="width:300px;height:200px;border:1px dashed">ここに置く</div>',
      script: `const d = document.getElementById('drop'); d.ondragenter = d.ondragover = e => e.preventDefault()
        d.ondrop = e => { e.preventDefault(); const file = e.dataTransfer.files[0]; said('dropped ' + (file ? file.name + ' ' + file.size : 'nothing')); if (file) post('${u}', form(['doc', file])) }`,
    }),
    'clears-field': () => onChoose(`post('${u}', form(['doc', file])); input.value = ''`),
    // ── The shapes the design expects to stop on ──
    chunked: () => onChoose(`const half = Math.floor(file.size / 2)
      await post('${u}/1', form(['chunk', file.slice(0, half)], ['part', '1'])); await post('${u}/2', form(['chunk', file.slice(half)], ['part', '2']))`),
    'raw-slice': () => onChoose(`put('${u}', file.slice(0, Math.floor(file.size / 2)))`),
    base64: () => onChoose(`const r = new FileReader(); r.onload = () => json('${u}', { data: r.result.split(',')[1] }); r.readAsDataURL(file)`),
    resize: () => onChoose(`try { const bitmap = await createImageBitmap(file); said('decoded ' + bitmap.width) } catch (error) { said('not decoded: ' + error.name) }`),
    digest: () => onChoose(`const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
      await json('${u}/digest', { sha: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') }); post('${u}/file', form(['doc', file]))`),
    'frame-same': () => ({ put: 'field', send: 'by-itself', html: `<iframe src="/s/frame-child" style="width:400px;height:200px"></iframe>`, script: '' }),
    'frame-other': () => ({ put: 'field', send: 'by-itself', html: `<iframe src="https://${STORE_HOST}/s/frame-child" style="width:400px;height:200px"></iframe>`, script: '' }),
    'frame-child': () => onChoose(`post('/u/frame', form(['doc', file]))`),
    websocket: () => onChoose(`const s = new WebSocket('wss://${PAGE_HOST}${u}'); s.onopen = () => { said('socket open'); s.send(file) }; s.onerror = () => said('socket refused')`),
    // ── A page that mixes things up: what can the app tell apart? ──
    'two-empty': () => onChoose(`post('${u}', form(['doc', file], ['copy', file]))`),
    'with-page-blob': () => onChoose(`post('${u}', form(['doc', file], ['extra', new Blob(['PAGE-OWN-BYTES'])]))`),
    'only-page-blob': () => onChoose(`post('${u}', form(['doc', new Blob(['PAGE-OWN-BYTES'])]))`),
    'wrapped-file': () => onChoose(`post('${u}', form(['doc', new Blob([file])]))`),
    'raw-page-blob': () => onChoose(`put('${u}', new Blob(['PAGE-OWN-BYTES']))`),
    'raw-page-file': () => onChoose(`put('${u}', new File(['PAGE-OWN-BYTES'], 'own.txt'))`),
  }
  const made = all[name]
  if (!made) throw new Error(`no such shape: ${name}`)
  const shape = made()
  return { ...shape, script: `${HELPERS}\n${shape.script}` }
}

export const SHAPES = [
  'form', 'on-select', 'on-select-progress', 'renamed', 'raw-put', 'raw-xhr', 'raw-buffer', 'other-host-put', 'other-host-post',
  'chooser-detached', 'chooser-hidden', 'hidden-field', 'nameless-field', 'drop-zone', 'clears-field',
  'chunked', 'raw-slice', 'base64', 'resize', 'digest', 'frame-same', 'frame-other', 'websocket',
  'two-empty', 'with-page-blob', 'only-page-blob', 'wrapped-file', 'raw-page-blob', 'raw-page-file',
]

export const page = (name: string): string => {
  const s = shapes(name)
  return `<!doctype html><meta charset="utf-8"><title>${name}</title><body>${s.html}<script>${s.script}</script>`
}
