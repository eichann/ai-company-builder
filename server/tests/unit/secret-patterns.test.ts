/**
 * The keys the shared list finds, and the ordinary text it lets through: a match stops a member's sync, so both sides
 * are pinned here. The samples are joined from parts: this file itself never looks like it holds a key.
 */
import { describe, expect, it } from 'vitest'
import { secretIn } from '../../../shared/core/secret-patterns'
import { SecretScanner, utf8Bytes } from '../../src/lib/push-check/rules'

/** `n` characters as a key's random part has them: capitals, small letters, digits, `-` and `_`. */
const random = (n: number) => 'Ab3dEf-Gh1jK_Lm5nOpQ7rStUv'.repeat(Math.ceil(n / 26)).slice(0, n)
const sk = (kind: string, n = 60) => ['sk', kind, random(n)].join('-')
const pem = (kind: string, end = 'BEGIN') => ['-----', end, ' ', kind, 'PRIVATE KEY', '-----'].join('')
const BODY = ['MIIE', random(60).replace(/[-_]/g, 'x')].join('')

/** What the push checker says of one added line, read as git hands it over (bytes). */
function pushed(line: string): string[] {
  const s = new SecretScanner('line')
  for (const l of ['diff --git a/f b/f', '+++ b/f', '@@ -0,0 +1 @@', `+${line}`]) s.push(utf8Bytes(l))
  return s.entries()
}

describe('the keys that are found', () => {
  const AI_KEY = 'OpenAI/Anthropic API Key'
  it.each([
    ['a named key', sk('ant-api03', 95), AI_KEY],
    ['a project key', sk('proj', 150), AI_KEY],
    ['a service account key', sk('svcacct', 150), AI_KEY],
    ['an admin key', sk('admin', 60), AI_KEY],
    ['one in a settings line', `API_KEY="${sk('proj')}"`, AI_KEY],
    ['one after Japanese text', `鍵は${sk('ant-api03', 95)}です`, AI_KEY],
    ['one after an escaped line break', `"env": "A=1\\n${sk('ant-api03', 95)}"`, AI_KEY],
    ['a key with no kind named', pem(''), 'Private Key'],
    ['one protected by a password', pem('ENCRYPTED '), 'Private Key'],
    ['one in a quoted setting over several lines', `KEY="${pem('')}`, 'Private Key'],
    ['a service account file, all on one line', `"private_key": "${pem('')}\\n${BODY}\\n${pem('', 'END')}\\n"`, 'Private Key'],
    ['the same, escaped twice', `${pem('')}\\\\n${BODY}`, 'Private Key'],
  ])('%s', (_what, line, name) => {
    expect(secretIn(line)).toBe(name)
    expect(pushed(line)).toEqual([`  - f (${name})`])
  })

  it('in a whole file, with either line ending', () => {
    for (const nl of ['\n', '\r\n']) expect(secretIn(['# メモ', pem(''), BODY, pem('', 'END'), ''].join(nl))).toBe('Private Key')
  })
})

describe('ordinary text that is let through', () => {
  it.each([
    'docs/task-management-2026-Q1-marketing-campaign-plan-for-the-new-product.md',
    'task-proj-2026-Q1-Marketing-Campaign-Plan-for-the-new-product-line-final',
    'desk-ant-2026-Q1-Marketing-Campaign-Plan-for-the-new-product-line-final',
    '.sk-proj-card-list-item-title-with-a-very-long-class-name-for-layout { margin: 0 }',
    'sk-project-management-2026-Q1-Marketing-Campaign-Plan-for-the-new-line',
    'sk-ant-api03-... の形の鍵を、管理者に登録してもらう',
    `sk-ant-api03-${'x'.repeat(80)}`,
    'sk-proj-Your-Project-Key-Goes-Here-Ask-The-Administrator-For-It',
    'sk-proj-Card-2-Title',
    '鍵は sk-proj- で始まります',
    `const body = pem.replace('${pem('')}', '').replace('${pem('', 'END')}', '')`,
    `const text = '${pem('')}\\n' + body + '\\n${pem('', 'END')}'`,
    `ファイルの1行目が「${pem('')}」なら、秘密の鍵です`,
    ['-----BEGIN ', 'PUBLIC KEY-----'].join(''),
    ['-----BEGIN ', 'CERTIFICATE-----'].join(''),
  ])('%s', line => {
    expect(secretIn(line)).toBeNull()
    expect(pushed(line)).toEqual([])
  })
})
