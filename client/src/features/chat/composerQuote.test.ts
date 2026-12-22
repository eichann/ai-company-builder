import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withQuote } from './composerQuote'

void test('a quoted paragraph goes above the person\'s words, every line of it a quote line, their words unchanged', () => {
  const draft = 'ここを短くしたい'
  const out = withQuote({ source: 'お礼の\n下書き.md', text: '佐藤様\nお打ち合わせのお礼です。\n\n# 見出し' }, draft)
  assert.equal(out, '> 引用：お礼の 下書き.md\n> 佐藤様\n> お打ち合わせのお礼です。\n>\n> # 見出し\n\nここを短くしたい')
  assert.ok(out.endsWith(draft))
  assert.equal(withQuote({ source: 'a.md', text: 'x' }, ''), '> 引用：a.md\n> x\n\n')
  const once = withQuote({ source: 'a.md', text: 'x' }, '本文')
  assert.equal(withQuote({ source: 'a.md', text: 'x' }, once), once)
})
