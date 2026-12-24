// The meter's sample sites (all fictional): one HTTPS server on op.test, a page set per task, ordinary business-site shapes.
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'

export interface Got {
  path: string
  body: string
  at: number
}
export interface MeterSites {
  writes: Got[]
  reads: string[]
  expire: boolean
  reset(): void
  close(): void
}

const NAV = [
  'ホーム',
  'お知らせ',
  '申請する',
  '申請の一覧',
  '承認する',
  '代理の設定',
  '通知の設定',
  '組織と人',
  '書式',
  'ヘルプ',
  '問い合わせ',
  '個人の設定',
]
const STYLE = `body{font:14px/1.6 system-ui;margin:0;color:#222}header{background:#345;color:#fff;padding:10px 16px}nav{float:left;width:170px;padding:12px}nav a{display:block;padding:4px 0}main{margin-left:190px;padding:16px;max-width:760px}label{display:block;margin-top:12px;font-size:13px}input,select,textarea{padding:6px;width:320px;font:inherit}button{padding:8px 18px;margin:14px 8px 0 0}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 10px}.err{color:#b00}`
export const shell = (
  title: string,
  main: string,
  script = '',
) => `<!doctype html><html lang="ja"><meta charset="utf-8"><title>${title}｜見本申請</title><style>${STYLE}</style>
<header>見本申請システム 見本 太郎さん</header><nav>${NAV.map((n, i) => `<a href="/menu/${i + 1}">${n}</a>`).join('')}</nav><main><h1>${title}</h1>${main}</main><script>${script}</script></html>`

const DONE = `const done=j=>{document.querySelector('main').innerHTML='<h1>受け付けました</h1><p>受付番号：<b>'+j.id+'</b></p><p>承認が終わるまで取り消せます。</p>'}`
const FIELDS = `<label for="title">件名</label><input id="title" name="title"><label for="kind">種類</label><select id="kind" name="kind"><option value="">選んでください</option><option>契約書の確認</option><option>押印</option><option>稟議</option><option>そのほか</option></select>
<label for="amount">金額（税抜）</label><input id="amount" name="amount" inputmode="numeric"><label for="due">希望日</label><input id="due" name="due" type="date"><label for="reason">理由</label><textarea id="reason" name="reason" rows="4"></textarea>`
const NEED = `const miss=[...document.querySelectorAll('input[name],select[name],textarea[name]')].filter(e=>!e.value);const old=document.querySelector('.err');if(old)old.remove();if(miss.length){document.querySelector('main').insertAdjacentHTML('beforeend','<p class="err">'+miss.map(e=>document.querySelector('label[for='+e.id+']').textContent).join('、')+'を入力してください。</p>');return}`

const APPLY = shell(
  '契約書の確認を申請する',
  `<p>すべての欄が必須です。</p>${FIELDS}<label for="contract">契約書（PDF）</label><input id="contract" name="contract" type="file"><div><button id="send" type="button">申請する</button><button type="button">下書き保存</button></div>`,
  `${DONE};document.getElementById('send').onclick=async()=>{${NEED}const f=new FormData();for(const n of ['title','kind','amount','due','reason'])f.append(n,document.getElementById(n).value);f.append('contract',document.getElementById('contract').files[0]);const r=await fetch('/apply/submit',{method:'POST',body:f});if(r.ok)done(await r.json())}`,
)
const jsonSend = (to: string, names: string[], before = '') =>
  `${DONE};document.getElementById('send').onclick=async()=>{${NEED}${before}const b={};for(const n of ${JSON.stringify(names)})b[n]=document.getElementById(n).value;const r=await fetch('${to}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});if(r.ok)done(await r.json())}`
const CONFIRM = shell(
  '押印を申請する',
  `${FIELDS}<div><button id="send" type="button">申請する</button></div>`,
  jsonSend(
    '/confirm/submit',
    ['title', 'kind', 'amount', 'due', 'reason'],
    `if(!confirm('この内容で申請します。よろしいですか？'))return;`,
  ),
)
const REQUEST = shell(
  '押印を申請する',
  `${FIELDS}<div><button id="send" type="button">申請する</button></div>`,
  jsonSend('/request/submit', ['title', 'kind', 'amount', 'due', 'reason']),
)
export const CLIENTS = Array.from({ length: 60 }, (_, i) => `見本${'東西南北中'[i % 5]}商事 ${String(i + 1).padStart(2, '0')}`)
const OPTIONS = shell(
  '取引先の見積もりを登録する',
  `<label for="client">取引先</label><select id="client" name="client"><option value="">選んでください</option>${CLIENTS.map(c => `<option>${c}</option>`).join('')}</select><label for="title">件名</label><input id="title" name="title"><label for="amount">金額（税抜）</label><input id="amount" name="amount"><div><button id="send" type="button">登録する</button></div>`,
  jsonSend('/options/submit', ['client', 'title', 'amount']),
)
const STEP = (n: 1 | 2 | 3, q: URLSearchParams) => {
  const keep = [...q].map(([k, v]) => `<input type="hidden" name="${k}" value="${v.replace(/"/g, '&quot;')}">`).join('')
  if (n === 1)
    return shell(
      '購入の申請（1/3 基本）',
      `<form action="/steps/2" method="get"><label for="title">件名</label><input id="title" name="title" required><label for="dept">部署</label><select id="dept" name="dept"><option>営業部</option><option>総務部</option><option>開発部</option></select><div><button>次へ</button></div></form>`,
    )
  if (n === 2)
    return shell(
      '購入の申請（2/3 明細）',
      `<form action="/steps/3" method="get">${keep}<label for="item">品名</label><input id="item" name="item" required><label for="count">個数</label><input id="count" name="count" required><label for="price">単価</label><input id="price" name="price" required><label for="due">納期</label><input id="due" name="due" type="date" required><div><button>次へ</button><a href="/steps/1">戻る</a></div></form>`,
    )
  const all = Object.fromEntries(q)
  return shell(
    '購入の申請（3/3 確認）',
    `<table>${[
      ['件名', 'title'],
      ['部署', 'dept'],
      ['品名', 'item'],
      ['個数', 'count'],
      ['単価', 'price'],
      ['納期', 'due'],
    ]
      .map(([l, k]) => `<tr><th>${l}</th><td>${all[k] ?? ''}</td></tr>`)
      .join('')}</table><div><button id="send" type="button">この内容で申請する</button><a href="/steps/1">修正する</a></div>`,
    `${DONE};document.getElementById('send').onclick=async()=>{const r=await fetch('/steps/submit',{method:'POST',headers:{'content-type':'application/json'},body:${JSON.stringify(JSON.stringify(all))}});if(r.ok)done(await r.json())}`,
  )
}
const row = (i: number) => ({
  id: `R-${1000 + i}`,
  title: `見本の申請 ${i}`,
  who: `見本 ${'一二三四五'[i % 5]}郎`,
  state: i % 3 === 0 ? '承認済み' : i % 3 === 1 ? '承認待ち' : '差し戻し',
})
const LIST = (p: number, popup: boolean) =>
  shell(
    '申請の一覧',
    `<p>全100件・${p}／5ページ</p><table><tr><th>番号</th><th>件名</th><th>申請した人</th></tr>${Array.from({ length: 20 }, (_, k) =>
      row((p - 1) * 20 + k + 1),
    )
      .map(
        r =>
          `<tr><td><a href="/${popup ? 'pop' : 'list'}/item/${r.id}"${popup ? ' target="_blank"' : ''}>${r.id}</a></td><td>${r.title}</td><td>${r.who}</td></tr>`,
      )
      .join(
        '',
      )}</table><p>${[1, 2, 3, 4, 5].map(n => (n === p ? n : `<a href="/${popup ? 'pop' : 'list'}?page=${n}">${n}</a>`)).join(' ')}</p>`,
  )
const ITEM = (id: string) => {
  const r = row(Number(id.slice(2)) - 1000)
  return shell(
    `申請 ${r.id}`,
    `<table><tr><th>件名</th><td>${r.title}</td></tr><tr><th>状態</th><td>${r.state}</td></tr><tr><th>いま見ている承認者</th><td>見本 花子</td></tr><tr><th>最後に動いた日</th><td>2026-12-18</td></tr></table>`,
  )
}
/** A department picked in a tree laid over the page: a branch opens on a press, the choice is taken with 「決める」. */
const TREE: Record<string, string[]> = { 見本本部: ['企画課', '経理課'], 東支社: ['営業一課', '営業二課'], 西支社: ['営業一課', '倉庫課'] }
const PICK_LAYER = shell(
  '備品の貸し出しを頼む',
  `<label for="item">品名</label><input id="item"><label for="dept">届け先の部署</label><input id="dept" readonly><button id="open" type="button">…</button><div><button id="send" type="button">頼む</button></div>
<div id="layer" hidden style="position:fixed;inset:40px;background:#fff;border:2px solid #333;padding:16px"><h2>部署</h2><ul>${Object.entries(TREE)
    .map(([b, ds]) => `<li><button type="button" class="b">${b}</button><ul hidden>${ds.map(d => `<li><label><input type="radio" name="d" value="${b} ${d}">${d}</label></li>`).join('')}</ul></li>`)
    .join('')}</ul><button id="take" type="button">決める</button><button id="shut" type="button">閉じる</button></div>`,
  `const L=document.getElementById('layer');document.getElementById('open').onclick=()=>{L.hidden=false};document.getElementById('shut').onclick=()=>{L.hidden=true};document.querySelectorAll('.b').forEach(b=>{b.onclick=()=>{b.nextElementSibling.hidden=!b.nextElementSibling.hidden}});document.getElementById('take').onclick=()=>{const c=document.querySelector('[name=d]:checked');if(c){document.getElementById('dept').value=c.value;L.hidden=true}};${jsonSend('/loan/submit', ['item', 'dept'])}`,
)
/** A supplier picked in a window of its own: nothing is listed before a search, a row takes it and closes the window. */
const PICK_WINDOW = shell(
  '注文を登録する',
  `<label for="client">取引先</label><input id="client" readonly><a href="#" onclick="window.open('/order/clients','w','width=520,height=420');return false">参照</a><label for="count">個数</label><input id="count"><div><button id="send" type="button">登録する</button></div>`,
  jsonSend('/order/submit', ['client', 'count']),
)
const PICK_WINDOW_LIST = (q: string) =>
  `<!doctype html><meta charset="utf-8"><title>取引先</title><form action="/order/clients"><input name="q" aria-label="名前の一部" value="${q.replace(/[<>&"]/g, '')}"><button>検索</button></form><table>${(q ? CLIENTS.filter(c => c.includes(q)) : [])
    .map(c => `<tr><td>${c}</td><td><a href="#" onclick="opener.document.getElementById('client').value='${c}';window.close();return false">選択</a></td></tr>`)
    .join('')}</table>`
const LOGIN = `<!doctype html><meta charset="utf-8"><title>ログイン｜見本申請</title><h1>時間がたったのでログインし直してください</h1><label>メール<input type="email"></label><label>パスワード<input type="password"></label><button>ログイン</button>`

export async function startSites(dir: string, port: number): Promise<MeterSites> {
  const s: MeterSites = {
    writes: [],
    reads: [],
    expire: false,
    reset() {
      s.writes = []
      s.reads = []
      s.expire = false
    },
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
  const server = https.createServer(
    { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) },
    (req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const u = new URL(req.url ?? '/', 'https://op.test')
        const html = (t: string) => {
          res.setHeader('content-type', 'text/html; charset=utf-8')
          res.end(t)
        }
        if (req.method !== 'GET') {
          s.writes.push({ path: u.pathname, body: Buffer.concat(chunks).toString('utf8'), at: Date.now() })
          res.writeHead(201, { 'content-type': 'application/json' })
          res.end(`{"id":"R-${2040 + s.writes.length}"}`)
          return
        }
        s.reads.push(u.pathname + u.search)
        if (u.pathname === '/apply') return html(APPLY)
        if (u.pathname === '/confirm') return html(CONFIRM)
        if (u.pathname === '/request') return html(REQUEST)
        if (u.pathname === '/options') return html(OPTIONS)
        if (u.pathname === '/loan') return html(PICK_LAYER)
        if (u.pathname === '/order') return html(PICK_WINDOW)
        if (u.pathname === '/order/clients') return html(PICK_WINDOW_LIST(u.searchParams.get('q') ?? ''))
        const st = /^\/steps\/([123])$/.exec(u.pathname)
        if (st) return html(s.expire && st[1] !== '1' ? LOGIN : STEP(Number(st[1]) as 1 | 2 | 3, u.searchParams))
        const it = /^\/(?:list|pop)\/item\/(R-\d{4})$/.exec(u.pathname)
        if (it) return html(ITEM(it[1]))
        if (u.pathname === '/list' || u.pathname === '/pop')
          return html(LIST(Math.min(5, Math.max(1, Number(u.searchParams.get('page') ?? '1'))), u.pathname === '/pop'))
        if (u.pathname.startsWith('/menu/')) return html(shell('案内', '<p>この見本では使いません。</p>'))
        if (u.pathname === '/') return html(shell('ホーム', '<p>見本のホームです。</p>'))
        res.writeHead(404)
        res.end()
      })
    },
  )
  await new Promise<void>(r => server.listen(port, '127.0.0.1', r))
  return s
}
