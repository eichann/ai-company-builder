// How the AI writes a file or a record in a reply, and what the member can press: rendered with the reading and the link
// MarkdownMessage uses (it cannot be loaded in plain Node: chat-remote-images.test.ts). What a press does and a path in
// backticks, which asks whether the file is here: tests/ui/chat-page-cards.spec.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { ChatLink } from './components/ChatLink'
import { chatLinkReading } from './chatLinkReading'
import { companyFileInCode } from './companyFileLinks'

const ROOT = '/Users/demo/会社'

function draw(text: string, root = ROOT): string {
  const a = ({ href, children }: { href?: string; children?: ReactNode }) => createElement(ChatLink, { href, rootPath: root }, children)
  return renderToStaticMarkup(createElement(Markdown, { ...chatLinkReading(root), components: { a }, skipHtml: true, children: text }))
}
const fileIn = (html: string) => /data-company-file="([^"]*)"/.exec(html)?.[1] ?? null

void test('a file of the company folder opens in every way the AI writes its link', () => {
  for (const [written, rel] of [
    ['[a](営業/提案書.md)', '営業/提案書.md'],
    ['[a](営業/見積.xlsx)', '営業/見積.xlsx'],
    [`[a](${ROOT}/営業/提案書.md)`, '営業/提案書.md'],
    ['[a](会社案内.html)', '会社案内.html'],
    ['[a](営業/提案書.md:12)', '営業/提案書.md'],
    ['[a](提案書.md:12)', '提案書.md'],
    ['[a](営業/提案書.md:12-20)', '営業/提案書.md'],
    ['[a](営業/提案書.md#目次)', '営業/提案書.md'],
    ['[a](営業/提案書.md#L12)', '営業/提案書.md'],
    ['[a](<営業/資 料.md>)', '営業/資 料.md'],
    ['見てください：[a](営業/資 料.md)。', '営業/資 料.md'],
    ['- **[a](営業/資料 (1).xlsx)**', '営業/資料 (1).xlsx'],
    ['[a](.claude/skills/mail/SKILL.md)', '.claude/skills/mail/SKILL.md'],
  ]) {
    const html = draw(written)
    assert.equal(fileIn(html), rel, written)
    assert.doesNotMatch(html, /<a |\]\(/, written)
  }
  const pages = ['[a](営業/a.html)', `[a](${ROOT}/営業/a.html)`, '[a](<営業/資 料.html>)', '[a](営業/資 料.html)', '[a](営業/a.html#top)', '[a](営業/a.html:3)']
  for (const written of pages) assert.match(draw(written), /data-chat-page-card/, written)
  assert.match(draw('[件名](acb-record:task-0123ab)'), /data-record-mention/)
  assert.match(draw('[a](https://example.com/x.md)'), /<a href="https:\/\/example\.com\/x\.md" target="_blank"/)
  assert.equal(fileIn(draw('[a](C:/Users/demo/会社/営業/提案書.md:12)', 'C:/Users/demo/会社')), '営業/提案書.md')
})

void test('what opens nothing is not something to press', () => {
  for (const written of [
    '[a](/tmp/よそ.md)', '[a](../よそ.md)', '[a](営業/../../よそ.md)', '[a](営業/%2e%2e/%2e%2e/よそ.md)', `[a](${ROOT}-other/営業/a.md)`,
    '[a](営業/x\u202Edm.md)', '[a](営業/x%E2%80%8B.md)', '[a](営業/.env)', '[a](.git/config.txt)', '[a](営業/.GIT/a.md)', '[a](営業)', '[a](営業/)',
    '[a](営業/a.md?b.md)', '[a](file:///Users/demo/会社/営業/a.md)', '[a](javascript:alert(1))', '[a](mailto:x@example.com)', '[a](#目次)', '[a](C:/会社/a.md)',
  ]) {
    const html = draw(written)
    assert.doesNotMatch(html, /<a |<button|href=/, written)
    assert.match(html, />a</, `${written}: its words stay`)
  }
  // Not a file of the company folder: the text stays as it was written.
  for (const text of ['[a](/tmp/よ そ.md)', '[a](../よ そ.md)', '[a](ただの 言葉)', '![a](営業/図 1.png)']) {
    assert.doesNotMatch(draw(text), /<a |<button/, text)
    assert.ok(draw(text).includes(text), text)
  }
})

void test('in backticks only a whole path below a folder is asked about, never a bare name or a command', () => {
  assert.equal(companyFileInCode('営業/資 料.md:12', ROOT)?.rel, '営業/資 料.md')
  assert.equal(companyFileInCode('営業/100%.md', ROOT)?.rel, '営業/100%.md')
  for (const code of ['package.json', '営業/*.md', '../よそ.md', '/tmp/よそ.md', '営業/', 'acb-record:task-0123ab', 'https://example.com/a.md', 'npm run build']) {
    assert.equal(companyFileInCode(code, ROOT), null, code)
  }
})

void test('a path in backticks is one to ask about in running text only: not in a link\'s own words, nor in a code block', () => {
  const marked = (text: string) => (draw(text).match(/data-file-words/g) ?? []).length
  assert.equal(marked('- **`営業/a.md`** と `営業/資 料.md`'), 2)
  // Its words are the link's: a button in a button would open two files with one press.
  for (const text of ['[`営業/a.md`](営業/b.md)', '[`営業/a.md`](https://example.com)', '```\n営業/a.md\n```', '    営業/a.md', '`npm run build`']) assert.equal(marked(text), 0, text)
  assert.equal(fileIn(draw('[`営業/a.md`](営業/b.md)')), '営業/b.md')
})
