// The form of the app's cards (owner 2026-12-25, `InfoCard`): one blue main button a card, and red only for deleting what
// cannot be taken back. What this reads is the source: a button made in another component and handed in is not seen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const SRC = path.resolve(import.meta.dirname, '../src')
const FILES = (readdirSync(SRC, { recursive: true }) as string[]).filter(f => f.endsWith('.tsx')).map(f => f.split(path.sep).join('/'))
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement
function tags(root: ts.Node): Tag[] {
  const out: Tag[] = []
  const visit = (n: ts.Node) => { if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n); ts.forEachChild(n, visit) }
  visit(root)
  return out
}
/** Every string a tag's `variant` can be (`busy ? 'danger' : 'primary'` is both). */
function variants(tag: Tag): string[] {
  const attr = tag.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'variant')
  const out: string[] = []
  const visit = (n: ts.Node) => { if (ts.isStringLiteralLike(n)) out.push(n.text); ts.forEachChild(n, visit) }
  if (attr) visit(attr)
  return out
}

/** Main buttons an `InfoCard` draws anywhere but in `primary`. */
function strayPrimaries(file: string, text: string): string[] {
  const sf = parse(file, text)
  const out: string[] = []
  for (const card of tags(sf).filter(t => t.tagName.getText() === 'InfoCard')) {
    const whole = ts.isJsxOpeningElement(card) ? card.parent : card
    const slot = card.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === 'primary')
    for (const t of tags(whole)) {
      if (!variants(t).includes('primary') || (slot && t.pos >= slot.pos && t.end <= slot.end)) continue
      out.push(`${file}:${sf.getLineAndCharacterOfPosition(t.getStart()).line + 1}`)
    }
  }
  return out
}

test('an InfoCard has its main button in `primary` alone: none beside it, in its body or behind ［くわしく］', () => {
  assert.deepEqual(FILES.flatMap(f => strayPrimaries(f, readFileSync(path.join(SRC, f), 'utf8'))), [])
  // The reader itself: a second one is found wherever it stands, the one in its place is not.
  assert.equal(strayPrimaries('a.tsx', `const a = <InfoCard primary={<Button variant="primary" />} others={<Button variant={x ? 'primary' : 'ghost'} />}><Button variant="primary" /></InfoCard>`).length, 2)
})

/** Who may draw the red button, and what it deletes. Sending is blue: a new entry is a delete that cannot be taken back. */
const RED: Record<string, string> = {
  'features/browser-plans/components/PressAsk.tsx': 'sends: turns blue with the browser cards (its file is in another open change); then this line goes',
  'features/chat/components/OkWaiversDialog.tsx': 'was red before the rule: ends every 「OK を省く」 at once',
  'shared/ui/ConfirmDialog.tsx': 'the question before a delete (`danger`)',
  'features/settings/components/CloudRunnerSection.tsx': 'was red before the rule: cuts off the company\'s cloud runner',
}
test('the red button is drawn only by the files listed: sending is never red', () => {
  const red = FILES.filter(f => tags(parse(f, readFileSync(path.join(SRC, f), 'utf8'))).some(t => t.tagName.getText() === 'Button' && variants(t).includes('danger')))
  assert.deepEqual(red.sort(), Object.keys(RED).sort())
})
