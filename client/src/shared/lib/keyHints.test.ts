// Key hints on Windows (keyHints.ts): said with that keyboard's names, and no hint on a screen goes past it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { windowsKeyHints } from './keyHints'
import { withoutComments } from '../../../../shared/testing/module-imports'
import ja from '../../i18n/locales/ja.json'

test('a hint reads as a Windows keyboard has its keys', () => {
  for (const [mac, windows] of [
    ['AIチャットを表示 (⌘⇧C)', 'AIチャットを表示 (Ctrl+Shift+C)'], ['送る（⌘+Enter）', '送る（Ctrl+Enter）'], ['⌘Enter またはほかの所', 'Ctrl+Enter またはほかの所'],
    ['文字の大きさ（⌘⌥0〜3）', '文字の大きさ（Ctrl+Alt+0〜3）'], ['⌘/Ctrl + Enter で回答', 'Ctrl + Enter で回答'], ['⌘K でいつでも', 'Ctrl+K でいつでも'],
    ['→ または Tab', '→ または Tab'], ['保存', '保存'],
  ]) assert.equal(windowsKeyHints(mac), windows)
  const texts = windowsKeyHints(JSON.stringify(ja))
  assert.doesNotThrow(() => JSON.parse(texts))
  assert.doesNotMatch(texts, /[⌃⌘⌥⇧]/)
})

test('only a Windows PC gets them; a Mac keeps the hint as written', async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  try {
    for (const [platform, shown] of [['Win32', '送る（Ctrl+Enter）'], ['MacIntel', '送る（⌘+Enter）']]) {
      Object.defineProperty(globalThis, 'navigator', { value: { platform }, configurable: true })
      const fresh = await import(`./keyHints?${platform}`) as typeof import('./keyHints')
      assert.equal(fresh.keyHints('送る（⌘+Enter）'), shown)
    }
  } finally {
    if (real) Object.defineProperty(globalThis, 'navigator', real); else Reflect.deleteProperty(globalThis, 'navigator')
  }
})

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
/** Shown as they are: they name both keyboards, or a Mac alone. The list only shrinks. */
const SAYS_ITS_OWN: Record<string, string> = {
  'features/inbox/model.ts': 'the 受け箱 button\'s name, read through keyHints where it is shown (InboxButton.tsx)',
  'features/settings/tomariCallKey.ts': '「⌘ か Ctrl」',
  'features/voice/voiceShortcut.ts': 'asks the PC itself; 「⌘またはCtrl」',
  'features/voice/components/VoiceShortcutSettings.tsx': 'voice input: a Mac\'s only',
}

test('a key hint in the renderer goes through keyHints', () => {
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/'))
    .filter(f => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'shared/lib/keyHints.ts')
  const past = files.filter(f => {
    const code = withoutComments(readFileSync(path.join(SRC, f), 'utf8'), f)
    return /[⌃⌘⌥⇧]/.test(code.replace(/\bkeyHints\((?:'[^'\n]*'|`[^`\n]*`)\)/g, ''))
  }).sort()
  assert.deepEqual(past, Object.keys(SAYS_ITS_OWN).sort())
})

test('…and so does every language\'s text file', () => {
  const setup = withoutComments(readFileSync(path.join(SRC, 'i18n/index.ts'), 'utf8'), 'i18n/index.ts')
  const texts = [...setup.matchAll(/translation:\s*([^\s}]+)/g)].map(m => m[1])
  assert.ok(texts.length >= 2)
  assert.deepEqual(texts.filter(given => !given.startsWith('onThisPc(')), [])
})
