// The Electron side of tests/browser-row-picture-electron.test.ts: a fictional statement, and the pictures the real window
// takes of one row of it.
import { nativeImage } from 'electron'
import { browserPartition } from '../../electron/features/browser/controller'
import type { RowAt } from '../../shared/browser-row-picture'
import { runScenarios, shell } from './scenarios'

const row = (colour: string, cells: string) => `<tr style="height:40px;background:${colour}">${cells}</tr>`
const PAGE = `<!doctype html><meta charset="utf-8"><title>みほん</title><body style="margin:0;background:#fff"><div style="height:1500px"></div>
<table style="border-collapse:collapse;width:600px">
${row('rgb(255,0,0)', '<td>2026/12/3</td><td>みほん商店</td><td>1,200円</td>')}
${row('rgb(0,255,0)', '<td>2026/12/4</td><td>となりの行</td><td>3,400円</td>')}
${row('rgb(0,0,255)', '<td>2026/12/5</td><td><input type="password" value="x" style="width:590px;height:38px;background:rgb(255,0,0)"></td>')}
</table><div style="position:relative;width:600px"><table style="border-collapse:collapse;width:600px">
${row('rgb(255,255,0)', '<td>2026/12/6</td><td>かぶさった行</td><td>5円</td>')}
</table><div style="position:absolute;left:0;top:0;width:400px;height:40px;background:#000"></div></div><div style="height:1500px"></div>`

/** The picture's size and the colours at its middle and near its top and bottom edges, each full or none. */
function seen(jpeg: Uint8Array) {
  const image = nativeImage.createFromBuffer(Buffer.from(jpeg))
  const { width, height } = image.getSize()
  const bitmap = image.toBitmap()
  const at = (x: number, y: number) => { const [b, g, r] = bitmap.subarray((y * width + x) * 4); return [r, g, b].map(v => Math.round(v! / 255)).join(',') }
  return { width, height, colours: [at(width >> 1, height >> 1), at(width - 3, 1), at(width - 3, height - 2)], jpeg: jpeg[0] === 0xff && jpeg[1] === 0xd8 }
}

runScenarios({
  rows: async () => {
    const win = shell.open({ partition: browserPartition('row', 'company-1', 'op.test'), site: { host: 'op.test', level: 'read', assetHosts: [] }, openedBy: 'ai', onClosed: () => {} })
    await win.whenLoaded!(new AbortController().signal)
    await win.webContents.loadURL('https://op.test/')
    await win.browse.enter(() => false)
    await win.webContents.executeJavaScript(`document.open(); document.write(${JSON.stringify(PAGE)}); document.close()`)
    await win.browse.snapshot()
    const take = async (at: RowAt) => { const got = await win.browse.rowPicture!(at); return got && { text: got.text, ...seen(got.jpeg) } }
    const all = { first: await take({ words: 'みほん商店' }), secret: await take({ words: '2026/12/5' }), two: await take({ words: '2026/12/' }), none: await take({ words: '無い行' }), covered: await take({ words: 'かぶさった行' }) }
    win.close()
    return all
  },
})
