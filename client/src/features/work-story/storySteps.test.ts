import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { WorkStory } from '../../../../shared/core/work-story'
import { counted, storyView } from './storySteps'

const story = (flow: string, part: Partial<WorkStory> = {}): WorkStory =>
  ({ format: 1, title: '発注', trouble: '', flow: `flowchart TD\n${flow}`, notes: [], open: [], from: [], ...part })
const order = (flow: string, base?: WorkStory, part?: Partial<WorkStory>) => storyView(story(flow, part), base).steps.map(s => s.at)

void test('the steps are counted as 手順: one digit with つ, two digits with 個', () => {
  assert.equal(counted(3), '3つの手順')
  assert.equal(counted(12), '12個の手順')
})

void test('the steps read as the picture does, start to end, one branch after the other, whatever order its text is in', () => {
  assert.deepEqual(order('s1[a] --> s3[c]\ns3 -->|はい| s4[d]\ns3 -->|いいえ| s7[g]\ns4 --> s5[e]\ns5 --> s7'), ['s1', 's3', 's4', 's5', 's7'])
  assert.deepEqual(order('s1[a] --> s10[n]\ns10 --> s2[b]'), ['s1', 's10', 's2'], 'a box put in later stands where it is, not at its number')
  assert.deepEqual(order('s1[a] --> s2[b]\ns2 --> s1\ns3[c]'), ['s3', 's1', 's2'], 'going back does not lose a box')
})

void test('nothing said is left out: at a box, at an arrow, at the whole, and at a number the picture does not have', () => {
  const said = [...'abcde'].map(text => ({ text }))
  const notes = ['s1', 's1>s2', 'all', 'any', 's9'].map((at, i) => ({ at, text: said[i].text }))
  const open = notes.map(n => ({ at: n.at, text: `${n.text}?` }))
  const view = storyView(story('s1[受ける] --> s2[送る]', { notes, open }))
  const texts = JSON.stringify([view.steps, view.whole, view.loose])
  for (const { text } of [...notes, ...open]) assert.ok(texts.includes(`"text":"${text}"`), text)
  assert.deepEqual(view.counts, { boxes: 2, explained: 1, open: 5, changed: 0 })
  const step = view.steps[0]
  assert.deepEqual([step.notes, step.open, step.arrows.map(a => [a.to, a.notes[0].text])], [[{ text: 'a' }], [{ text: 'a?' }], [['s2', 'b']]], 'what is not settled stands with the box it is about')
})

void test('against its base: what came, went and changed is told at its box, what was said before included', () => {
  const base = story('s1[受ける] --> s2[決める]\ns2 -->|はい| s3[送る]\ns2 -->|いいえ| s4[断る]', { trouble: '遅い', notes: [{ at: 's1', text: '紙' }, { at: 's2', text: '部長' }, { at: 's2>s3', text: '急ぎ' }] })
  const now = story('s1[受ける] --> s5[自動で決める]\ns5 -->|はい| s3[送る]\ns5 -->|いいえ| s4[断る]', { notes: [{ at: 's1', text: '画面' }], from: [{ at: 's5', was: ['s2'] }] })
  const view = storyView(now, base)
  assert.deepEqual(view.steps.map(s => [s.at, s.change]), [['s1', 'changed'], ['s2', 'gone'], ['s5', 'added'], ['s3', undefined], ['s4', undefined]])
  assert.deepEqual(view.steps[0].notes, [{ text: '紙', change: 'gone' }, { text: '画面', change: 'added' }])
  assert.deepEqual([view.steps[1].notes.map(n => n.text), view.steps[1].related, view.steps[2].related], [['部長'], ['s5'], ['s2']])
  assert.deepEqual(view.steps[1].arrows.map(a => [a.words, a.to, a.change, a.notes]), [['はい', 's3', 'gone', [{ text: '急ぎ', change: 'gone' }]], ['いいえ', 's4', 'gone', []]], 'its conditions with it')
  assert.deepEqual([view.counts.changed, view.troubleWas, view.pictureChanged], [4, '遅い', false])
})

void test('an arrow between boxes that stayed is a change of the box it leaves', () => {
  const base = story('s1[a] -->|はい| s2[b]\ns1 --> s3[c]')
  const view = storyView(story('s1[a] -->|急ぎ| s2[b]\ns2 --> s3[c]'), base)
  assert.deepEqual(view.steps.filter(s => s.change).map(s => [s.at, s.arrows.map(a => [a.to, a.change, a.words, a.wasWords])]),
    [['s1', [['s2', 'changed', '急ぎ', 'はい'], ['s3', 'gone', '', undefined]]], ['s2', [['s3', 'added', '', undefined]]]])
  assert.deepEqual([storyView(base, base).counts.changed, storyView(base, base).pictureChanged], [0, false])
})

void test('the list alone tells where to go: at every parting, and where the next step is not the next one here', () => {
  const view = storyView(story('s1[a] --> s2[b]\ns2 -->|はい| s3[c]\ns2 -->|いいえ| s4[d]\ns3 --> s5[e]\ns4 --> s5'))
  assert.deepEqual(view.steps.map(s => [s.at, s.arrows.map(a => `${a.words}>${a.to}`), s.bare]),
    [['s1', [], true], ['s2', ['はい>s3', 'いいえ>s4'], true], ['s3', ['>s5'], true], ['s4', [], true], ['s5', [], true]])
})

void test('a group comes whole in the list, where its first box is', () => {
  const view = storyView(story('subgraph g[控え]\ns1[a]\ns3[c]\nend\ns1 --> s2[b]\ns2 --> s3'))
  assert.deepEqual(view.steps.map(s => [s.at, s.groups.map(g => g.words)]), [['s1', ['控え']], ['s3', ['控え']], ['s2', []]])
})

void test('an arrow at a group is told at the box it is drawn from, and the group is no step of its own', () => {
  const view = storyView(story('subgraph team[班]\ns1[a]\nend\nteam -->|済み| s2[b]', { notes: [{ at: 'team>s2', text: '翌日' }, { at: 'team', text: '3人' }] }))
  assert.deepEqual(view.steps.map(s => [s.at, s.arrows.map(a => [a.to, a.words, a.notes[0]?.text])]), [['s1', [['s2', '済み', '翌日']]], ['s2', []]])
  assert.deepEqual(view.loose, [{ text: '3人' }])
})

void test('a way to a box that went is not told as one of today; what was said on it is, as gone', () => {
  const base = story('s1[a] -->|承認| s2[b]\ns1 --> s3[c]', { notes: [{ at: 's1>s2', text: '部長' }] })
  assert.deepEqual(storyView(story('s1[a] --> s3[c]'), story('s1[a] --> s2[b]\ns1 --> s3[c]')).steps.find(s => s.at === 's1')!.arrows, [])
  const [arrow] = storyView(story('s1[a] --> s3[c]'), base).steps.find(s => s.at === 's1')!.arrows
  assert.deepEqual([arrow.change, arrow.words, arrow.notes], ['gone', '承認', [{ text: '部長', change: 'gone' }]])
})

void test('a change at a number the picture does not have is told, too', () => {
  const at = (text: string) => story('s1[a]', { open: [{ at: 's9', text }] })
  const view = storyView(at('新しい問い'), at('前の問い'))
  assert.deepEqual([view.counts.changed, view.loose], [1, [{ text: '前の問い', change: 'gone' }, { text: '新しい問い', change: 'added' }]])
})

void test('a condition that leads to a new box, or led to one that went, is told where it is decided; one said there before is no change', () => {
  const told = (now: string, base: string) => storyView(story(now), story(base)).steps.map(s => [s.at, s.change, s.arrows.map(a => `${a.words}>${a.to} ${a.change ?? ''}`)])
  assert.deepEqual(told('s1[a] -->|10万円以上| s3[c]\ns1 --> s2[b]', 's1[a] --> s2[b]'), [['s1', 'changed', ['10万円以上>s3 added', '>s2 ']], ['s3', 'added', []], ['s2', undefined, []]])
  assert.deepEqual(told('s1[a] --> s2[b]', 's1[a] -->|10万円以上| s3[c]\ns1 --> s2[b]'), [['s1', 'changed', ['10万円以上>s3 gone']], ['s2', undefined, []], ['s3', 'gone', []]])
  assert.deepEqual(told('s1[a] -->|はい| s3[c]', 's1[a] -->|はい| s2[b]'), [['s1', undefined, ['はい>s3 ']], ['s3', 'added', []], ['s2', 'gone', []]])
})

void test('a way on to a box without a number has that box\'s words', () => {
  const view = storyView(story('s1[a] -->|はい| fin[終わり]\ns1 -->|いいえ| s2[b]'))
  assert.deepEqual(view.steps[0].arrows.map(a => [a.words, a.toWords]), [['はい', '終わり'], ['いいえ', 'b']])
})

void test('boxes in another group say where they were, and moving together is one change', () => {
  const view = storyView(story('subgraph g[受付]\ns1[a]\ns2[b]\nend\ns3[c]'), story('s1[a]\ns2[b]\nsubgraph g[受付]\ns3[c]\nend'))
  assert.deepEqual(view.steps.map(s => [s.at, s.change, s.wasIn]), [['s1', 'changed', []], ['s2', 'changed', []], ['s3', 'changed', ['受付']]])
  assert.equal(view.counts.changed, 2)
  assert.equal(storyView(story('s1{a}'), story('s1[a]')).pictureChanged, true)
})

void test('what is said now at a box that went is still on the page', () => {
  const at = (flow: string, text: string) => story(flow, { notes: [{ at: 's2', text }, { at: 's2', text: '変わらない' }] })
  const view = storyView(at('s1[a]', '今の説明'), at('s1[a] --> s2[b]', '前の説明'))
  assert.deepEqual([view.steps.find(s => s.at === 's2')!.notes, view.loose], [[{ text: '前の説明', change: 'gone' }], [{ text: '今の説明', change: 'added' }, { text: '変わらない' }]])
})

void test('a long story with much said of it is read at once', () => {
  const flow = Array.from({ length: 480 }, (_, i) => `s${i + 1}[箱] --> s${i + 2}`).slice(0, 479).join('\n')
  const notes = Array.from({ length: 9_000 }, (_, i) => ({ at: `s${i % 480 + 1}`, text: `話${i}` }))
  const start = performance.now()
  storyView(story(flow, { notes: notes.map(n => ({ ...n, text: `${n.text}。` })) }), story(flow, { notes }))
  assert.ok(performance.now() - start < 2_000, `${performance.now() - start} ms`)
})

void test('a picture that is not there yet and one that cannot be read are not the same', () => {
  assert.deepEqual(['', 'sequenceDiagram\n  a->>b: c', 'flowchart TD\ns1[a]'].map(flow => storyView({ ...story(''), flow }).picture), ['none', 'unread', 'drawn'])
})

void test('a group with another name is one change, told at the group and not at each of its boxes', () => {
  const inside = 's1[a]\ns2[b]\nsubgraph k[電話]\ns3[c]\nend\nend'
  for (const [now, id, wasId] of [['g[窓口]', 'g', 'g'], ['窓口', '窓口', 'g']]) {
    const view = storyView(story(`subgraph ${now}\n${inside}`), story(`subgraph g[受付]\n${inside}`))
    assert.deepEqual([...view.renamed], [[id, { was: '受付', wasId }]])
    assert.deepEqual([view.steps.map(s => s.change), view.counts.changed, view.pictureChanged], [[undefined, undefined, undefined], 1, false])
  }
  // One of its boxes elsewhere: not the same group with another name.
  assert.equal(storyView(story('subgraph g[窓口]\ns1[a]\nend\ns2[b]'), story('subgraph g[受付]\ns1[a]\ns2[b]\nend')).renamed.size, 0)
})
