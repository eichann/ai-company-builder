// The pages of ./reading.ts (all fictional): a first page with a link to each of the others. Each fills its middle with a
// colour of its own, so that a picture of the wrong page is told from the right one.
export const READING_ANSWERS = ['一日中空いている', '空いていない']
export const READING_CASES = [
  { id: 'red', link: '2月13日の部屋', words: '音楽室 | 終日空き', colour: '1,0,0' },
  // The words come half a second after the page: what was drawn before is not what is read.
  { id: 'late', link: '2月14日の部屋', words: '音楽室 | 満室', colour: '0,0,1' },
]
const page = (body: string, colour: string) => `<!doctype html><html lang="ja"><meta charset="utf-8"><title>みほん</title><style>body{margin:0;height:100vh;background:${colour}}</style>${body}</html>`
const table = (state: string) => `<table><tr><th>部屋</th><th>空き具合</th></tr><tr><td>音楽室</td><td>${state}</td></tr></table>`

export function readingPage(url: string): string {
  if (url === '/reading/red') return page(table('終日空き'), 'rgb(255,0,0)')
  if (url === '/reading/late') return page(`<p id="p">読み込み中</p><script>setTimeout(() => { document.getElementById('p').outerHTML = ${JSON.stringify(table('満室'))}; document.body.style.background = 'rgb(0,0,255)' }, 500)</script>`, 'rgb(0,255,0)')
  return page(READING_CASES.map(c => `<p><a href="/reading/${c.id}">${c.link}</a></p>`).join(''), 'rgb(255,255,255)')
}
