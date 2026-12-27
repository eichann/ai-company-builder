// What ACB tells the AI, and where (chat-and-agents.md "What ACB tells the AI"): the conversation's standing
// instructions go to the agent's own instructions slot; this turn's words (the department on screen) go with the turn.
// Without the split, a Claude Code chat would lose ACB's tool and safety paragraphs, or carry the tab of the moment
// in its system prompt.
import { test } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { FILE_LINK_INSTRUCTION, RICH_HTML_EXAMPLES } from '../shared/reply-style'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }

async function turnOf(body: Record<string, unknown>, extraConfig: Record<string, unknown> = {}) {
  const { startChatServer } = await import('../electron/chat-server')
  let request: { standingInstructions?: string } | undefined
  let system = ''
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    createRecordTools: async () => ({ specs: [{ name: 'records_get' }], instructions: '\n\n【会社の記録】RECORD_RULES', close: async () => {}, execute: async () => '', readTask: async () => null }),
    createConnection: () => ({
      id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
      createTitleModel: () => { throw new Error('no title') },
      createChatModel: (req: { standingInstructions?: string }) => {
        request = req
        return new MockLanguageModelV3({
          doStream: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
            system = options.prompt.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
            return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }
          },
        })
      },
    }),
    ...extraConfig,
  } as never)
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], companyId: 'co', companyRootPath: os.tmpdir(), workingDirectory: os.tmpdir(), appSessionId: 'conv-standing-01', ...body }),
    })
    await res.text()
  } finally { server.server.close() }
  return { standing: request?.standingInstructions ?? '', system }
}

test('a consultation: ACB\'s standing rules reach the agent\'s own slot, the work\'s department clue rides with the turn', async () => {
  const { standing, system } = await turnOf({ activeDepartment: { name: '営業部', folder: '営業部' } })
  assert.match(standing, /返事の読み手/)
  assert.match(standing, /作業ディレクトリ/)
  assert.match(standing, /RECORD_RULES/)
  assert.doesNotMatch(standing, /いまの作業の手がかり/)
  assert.match(system, /いまの作業の手がかり: .*部署「営業部」/)
  assert.doesNotMatch(system, /RECORD_RULES/)
  // No clue is never 全社: the AI is told to judge, then 所属, then ask (design memo 2026-12-11 §3).
  const none = await turnOf({})
  assert.doesNotMatch(none.system, /全社共通の画面/)
  assert.match(none.system, /全社の話と決めつけないでください/)
})

// Owner decision 2026-12-16 (calendar.md "Free slots for the AI"): a chat asked for free time used the member's own outside
// MCP tool and failed. Every consultation is told ACB's own tools come first; an automatic step (only ACB's tools) is not.
test('every consultation is told to use ACB\'s tools first for the calendar, mail and records; an automatic step is not', async () => {
  const { standing } = await turnOf({})
  assert.match(standing, /まず ACB の道具/)
  assert.match(standing, /calendar_free_slots/)
  const noFolder = await turnOf({ workingDirectory: undefined })
  assert.match(noFolder.standing, /まず ACB の道具/)
})

// A path with a space outside `<>` is no link in Markdown, and the page line that shows the form goes with リッチ only.
test('every consultation is told once how to link a file, whatever 「返事の形」 and whichever AI', async () => {
  for (const body of [{}, { replyStyle: 'rich' }, { authMode: 'api-key' }, { workingDirectory: undefined }]) {
    const { standing, system } = await turnOf(body)
    assert.equal((standing + system).split(FILE_LINK_INSTRUCTION).length - 1, 1, JSON.stringify(body))
  }
})

// 「返事の形」 (reply-style.ts): ふつう adds nothing to what the AI is told; リッチ one line with the turn (so switching
// takes effect at the next message), and only for an agent the registry says takes it.
test('「返事の形」: the plain reply adds nothing, a rich one adds the diagram line to this turn only, and only for an agent that takes it', async () => {
  const plain = await turnOf({})
  assert.doesNotMatch(plain.system + plain.standing, /mermaid/)
  const rich = await turnOf({ replyStyle: 'rich' })
  assert.match(rich.system, /mermaid か ```svg/)
  assert.doesNotMatch(rich.standing, /mermaid/)
  const unknown = await turnOf({ replyStyle: 'fancy' })
  assert.doesNotMatch(unknown.system, /mermaid/)
  const apiKey = await turnOf({ replyStyle: 'rich', authMode: 'api-key' })
  assert.doesNotMatch(apiKey.system + apiKey.standing, /mermaid/)
})

// The rich-reply line (```acb-html / ```acb-slide, the ready-made pieces and examples) rides with リッチ only: ふつう still
// draws such a block (the chat does not ask the setting) but the AI is not told to write one; nor through the API key.
// Memo 63: told only "you may", the AI almost never drew one, so an answer with a shape is told to carry one.
test('「返事の形：リッチ」 tells this turn to draw an answer with a shape in ```acb-html, with the pieces and examples; ふつう, another value and the API key do not', async () => {
  const rich = await turnOf({ replyStyle: 'rich' })
  assert.match(rich.system, /at least one ```acb-html code block/)
  assert.match(rich.system, /A greeting, a one-line answer or plain prose needs none/)
  assert.match(rich.system, /```acb-slide/)
  // Owner 2026-12-06: replies repeated one list as a line, a row of boxes and tabs; the line says each piece adds something.
  assert.match(rich.system, /Each piece must add something the text does not already say/)
  for (const example of RICH_HTML_EXAMPLES) assert.ok(rich.system.includes(example), example)
  for (const piece of ['acb-key', 'acb-warn', 'acb-steps', 'acb-compare', 'acb-tabs', 'acb-tip', 'acb-bar']) assert.ok(rich.system.includes(piece), piece)
  assert.doesNotMatch(rich.standing, /acb-/)
  for (const body of [{}, { replyStyle: 'plain' }, { replyStyle: 'fancy' }, { replyStyle: 'rich', authMode: 'api-key' }]) {
    const other = await turnOf(body)
    assert.doesNotMatch(other.system + other.standing, /acb-/, JSON.stringify(body))
  }
})

// A rich reply's page goes to the member's 今日のフォルダ only (reply-style.ts: never synced, the member's alone until
// moved). A request cannot point the AI anywhere else: a today folder not of the app's shape gives no page line.
test('「返事の形：リッチ」 names the member\'s 今日のフォルダ as where a page goes; no today folder, another shape or ふつう: no page line', async () => {
  const today = '営業部/.personal/inbox/日付別/2026/20261128'
  const rich = await turnOf({ replyStyle: 'rich', todayFolder: today })
  assert.ok(rich.system.includes(`「${os.tmpdir().replace(/[\\/]+$/, '')}/${today}/ページ/」に作り`), rich.system)
  assert.doesNotMatch(rich.standing, /HTML ファイル/)
  for (const todayFolder of [undefined, '営業部/共有/ページ', '../.ssh', '営業部/.personal/inbox/日付別/2026/20261128/../../../共有']) {
    const other = await turnOf({ replyStyle: 'rich', todayFolder })
    assert.match(other.system, /mermaid か ```svg/)
    assert.doesNotMatch(other.system, /HTML ファイル/, String(todayFolder))
  }
  const plain = await turnOf({ todayFolder: today })
  assert.doesNotMatch(plain.system + plain.standing, /HTML ファイル/)
  const apiKey = await turnOf({ replyStyle: 'rich', todayFolder: today, authMode: 'api-key' })
  assert.doesNotMatch(apiKey.system + apiKey.standing, /HTML ファイル/)
})

// The member's own shape (「フォルダの分け方」) is accepted, but never through a link: one inside .personal/ to a shared
// folder would have the AI write where everyone sees it (file-guards.ts linkOnTheWay).
test('a today folder in the member\'s own shape gets the page line; one reached through a link does not', async () => {
  const dept = `today-link-${process.pid}`
  const base = path.join(os.tmpdir(), dept)
  fs.mkdirSync(path.join(base, '.personal'), { recursive: true })
  fs.mkdirSync(path.join(base, '共有'), { recursive: true })
  fs.symlinkSync(path.join(base, '共有'), path.join(base, '.personal', 'リンク'))
  try {
    const own = await turnOf({ replyStyle: 'rich', todayFolder: `${dept}/.personal/メモ/2026/12月/07日` })
    assert.match(own.system, /HTML ファイル/)
    const linked = await turnOf({ replyStyle: 'rich', todayFolder: `${dept}/.personal/リンク/2026-12-07` })
    assert.doesNotMatch(linked.system, /HTML ファイル/)
    // A link as the page folder itself, below a real day folder.
    fs.mkdirSync(path.join(base, '.personal', '日々', '2026-12-07'), { recursive: true })
    fs.symlinkSync(path.join(base, '共有'), path.join(base, '.personal', '日々', '2026-12-07', 'ページ'))
    const pageLinked = await turnOf({ replyStyle: 'rich', todayFolder: `${dept}/.personal/日々/2026-12-07` })
    assert.doesNotMatch(pageLinked.system, /HTML ファイル/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

// Images in a document (files-and-editor.md "Images in a document"): the AI is told the very place and shape a pasted
// image gets (both written from client/shared/document-images.ts), once for the conversation, not with every turn.
test('the AI is told to put a document\'s image in images/ beside it, in the same shape as a pasted one', async () => {
  const { documentImageMarkdown, documentImageName } = await import('../shared/document-images')
  const { standing, system } = await turnOf({})
  assert.ok(standing.includes('文書と同じフォルダの「images/」'), standing)
  assert.ok(standing.includes(documentImageMarkdown(documentImageName(new Date(2026, 10, 29, 14, 30, 5), 'png'))), standing)
  assert.doesNotMatch(system, /文書の画像/)
})

test('the API key\'s default system prompt never asks the model to write out its reasoning (flagged as reasoning extraction)', async () => {
  const { buildSystemPrompt } = await import('../electron/features/chat/system-prompt')
  const prompt = buildSystemPrompt('/tmp/company')
  assert.doesNotMatch(prompt, /<think>|思考過程|思考には/)
})

// Fable F18 (audit 12-17): a Skill's tools/ web app was abolished on 2026-12-13 (#1207: the app no longer runs it), so
// the AI is never taught to make one.
test('the AI is never told to make a Skill\'s tools/ folder', async () => {
  const { buildSystemPrompt } = await import('../electron/features/chat/system-prompt')
  assert.doesNotMatch(buildSystemPrompt('/tmp/company'), /tools\//)
})

// Sub-agents (chat-and-agents.md "Sub-agents", owner 2026-12-17): the AI is told when to split its reading into helpers,
// in words that follow the conversation's own tools — never offering a sub-agent the turn cannot start.
test('sub-agents: an ordinary consultation is told when to use them, a read-only one only its helper, a held one and other agents nothing', async () => {
  const ordinary = await turnOf({})
  assert.match(ordinary.standing, /【手分けして調べる（サブエージェント）】/)
  assert.doesNotMatch(ordinary.standing, /acb-reader/)
  const readOnly = await turnOf({}, { ownToolsOf: () => 'read' })
  assert.match(readOnly.standing, /subagent_type: "acb-reader"/)
  const held = await turnOf({}, { ownToolsOf: () => 'files' })
  assert.doesNotMatch(held.standing, /サブエージェント/)
  const unknown = await turnOf({}, { ownToolsOf: () => { throw new Error('unreadable') } })
  assert.doesNotMatch(unknown.standing, /サブエージェント/)
  const apiKey = await turnOf({ authMode: 'api-key' })
  assert.doesNotMatch(apiKey.standing + apiKey.system, /サブエージェント/)
})
