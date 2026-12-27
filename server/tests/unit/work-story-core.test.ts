/**
 * 「仕事の説明」 (shared/core/work-story.ts), the rules alone: nothing is stored and no door offers it yet.
 *
 * Guards:
 * - five kinds of work, from an easy one to half a year of waits, fit the one shape, with every explanation at a place in the picture;
 * - what a person said is never refused or lost because of the picture: an unreadable picture, a wrong number;
 * - a broken shape is refused with codes that never carry the text;
 * - words that look like arrows or numbers are not read as such;
 * - a change since the base is told by number (split and merged boxes with where they come from), the words of a condition
 *   included, and that the picture changed is always told, whether or not the reading can name it;
 * - a broken or huge picture is read in no time and never stops the server.
 */
import { describe, expect, it } from 'vitest'
import { compareWithBase, numberCheck, readFlow, WORK_STORY_FLOW_MAX, WORK_STORY_MAX, workStoryProblems, type WorkStory } from '../../../shared/core/work-story'
import { GRANT, LUNCH, ORDER, ORDER_NEXT, WORK_STORIES } from '../fixtures/work-stories'

const arrowsOf = (flow: string) => Object.fromEntries(readFlow(`flowchart TD\n${flow}`).arrows)
const boxesOf = (flow: string) => Object.fromEntries(readFlow(`flowchart TD\n${flow}`).boxes)
const kinds = (base: WorkStory, now: WorkStory) => compareWithBase(base, now).map(c => ('at' in c ? `${c.kind} ${c.at}` : c.kind))

describe('the shape holds every kind of work', () => {
  it.each(Object.entries(WORK_STORIES))('%s fits, and every explanation is at a place in its picture', (_, story) => {
    expect(workStoryProblems(story)).toEqual([])
    expect(numberCheck(story).loose).toEqual([])
    expect(compareWithBase(story, structuredClone(story))).toEqual([])
  })

  it('a place written with spaces is the same place', () => {
    const story = { ...ORDER, notes: ORDER.notes.map(n => ({ ...n, at: n.at.replace('>', ' > ') })) }
    expect(numberCheck(story).loose).toEqual([])
    expect(compareWithBase(ORDER, story)).toEqual([])
  })

  it('tells which boxes nobody has explained yet', () => {
    expect(numberCheck(LUNCH).bare).toEqual(['s1', 's3', 's4'])
    expect(numberCheck(ORDER).bare).toEqual(['s6', 's8'])
  })
})

describe('what a person said is not lost because of the picture', () => {
  it.each([
    ['no picture yet', ''],
    ['a sentence', 'まだ図になっていません'],
    ['another kind of picture', 'sequenceDiagram\n  田中->>課長: 承認のお願い'],
    ['a broken one', 'flowchart TD\n  s1["閉じていない --> s2'],
  ])('%s: the story is taken as it is, and the explanations are told as having no place', (_, flow) => {
    const story = { ...GRANT, flow }
    expect(workStoryProblems(story)).toEqual([])
    expect(numberCheck(story).loose).toEqual(expect.arrayContaining(GRANT.notes.filter(n => /^s/.test(n.at))))
    expect(numberCheck(story).loose.map(n => n.at)).not.toContain('any')
  })

  it('an explanation at a number, an arrow or a word that is not in the picture is taken and told', () => {
    const lost = [{ at: 's99', text: '図に無い話' }, { at: 's1>s5', text: '図に無い矢印の話' }, { at: 'どこか', text: '番号の無い話' }]
    const story = { ...LUNCH, notes: [...LUNCH.notes, ...lost] }
    expect(workStoryProblems(story)).toEqual([])
    expect(numberCheck(story).loose).toEqual(lost)
  })
})

describe('a broken shape is refused, in codes only', () => {
  it.each<[string, unknown, string]>([
    ['not an object', [LUNCH], 'story.NOT_OBJECT'],
    ['a key nobody knows', { ...LUNCH, conversation: '会話の全部' }, 'story.UNKNOWN_KEY'],
    ['a key inside an explanation', { ...LUNCH, notes: [{ at: 's1', text: 'あ', customer: 'みほん商店' }] }, 'story.notes.0.UNKNOWN_KEY'],
    ['a missing part', { ...LUNCH, open: undefined, notes: 'なし' }, 'story.notes.INVALID'],
    ['another format', { ...LUNCH, format: 2 }, 'story.format.UNKNOWN'],
    ['no title', { ...LUNCH, title: ' ' }, 'story.title.INVALID'],
    ['an empty explanation', { ...LUNCH, open: [{ at: 's1', text: '' }] }, 'story.open.0.INVALID'],
    ['an origin that is not a list', { ...LUNCH, from: [{ at: 's1', was: 's2' }] }, 'story.from.0.INVALID'],
    ['a picture the app cannot draw', { ...LUNCH, flow: 'あ'.repeat(WORK_STORY_FLOW_MAX + 1) }, 'story.flow.TOO_LONG'],
    ['too much in all', { ...LUNCH, notes: [{ at: 'all', text: 'あ'.repeat(WORK_STORY_MAX) }] }, 'story.TOO_LONG'],
  ])('%s', (_, value, code) => {
    const problems = workStoryProblems(value)
    expect(problems).toContain(code)
    expect(problems.join()).toMatch(/^[\w.,]+$/)
  })
})

describe('reading the picture', () => {
  it('reads chains, several boxes at once, words on an arrow either way, and boxes without a number', () => {
    expect(arrowsOf('s1 --> s2 -->|はい| s3')).toEqual({ 's1>s2': [''], 's2>s3': ['はい'] })
    expect(arrowsOf('s1 & s2 --> s3["甲"] & s4')).toEqual({ 's1>s3': [''], 's1>s4': [''], 's2>s3': [''], 's2>s4': [''] })
    expect(arrowsOf('s1 -- 10万円以上 --> s2\ns1 -. 急ぎ .-> s3\ns1 == 必ず ==> s4')).toEqual({ 's1>s2': ['10万円以上'], 's1>s3': ['急ぎ'], 's1>s4': ['必ず'] })
    expect(arrowsOf('s1 --> fork((同時)) --> s2')).toEqual({ 's1>fork': [''], 'fork>s2': [''] })
  })

  it('reads what stands on the first line too', () => {
    expect([...readFlow('graph LR; s1[受注]-->s2(確認);').arrows.keys()]).toEqual(['s1>s2'])
    expect([...readFlow('flowchart TD s1[受注] --> s2[確認]').boxes.keys()]).toEqual(['s1', 's2'])
  })

  it('does not read what is written in words, comments and colours', () => {
    const flow = 's1["表[甲] --> s8 を見る; 続き"] -->|"s5 --> s6"| s2[注文 --> 確認]\n%% s3 --> s4\nstyle s1 fill:#fff\nclass s1 wait\nsubgraph s8["まとめ"]\ns9:::wait\nend'
    expect(arrowsOf(flow)).toEqual({ 's1>s2': ['s5 --> s6'] })
    expect(Object.keys(boxesOf(flow)).sort()).toEqual(['s1', 's2'])
  })

  it('reads the groups, one inside another, and which each box stands in', () => {
    const { groups, groupOf, boxes } = readFlow('flowchart TD\ns1[受注]\nsubgraph g1["確かめる (二人)"]\ns1 --> s2[見る]\nsubgraph g2[中]\ns3[電話]\nend\ns4[控え]\nend\nsubgraph あとの 仕事\ns2 --> s5[送る]\nend\ns5 --> s6[終わり]')
    expect([...groups]).toEqual([['g1', { words: '確かめる (二人)', in: null }], ['g2', { words: '中', in: 'g1' }], ['あとの', { words: 'あとの 仕事', in: null }]])
    expect(Object.fromEntries(groupOf)).toEqual({ s1: 'g1', s2: 'g1', s3: 'g2', s4: 'g1', s5: 'あとの' })
    expect([...boxes.keys()]).toEqual(['s1', 's2', 's3', 's4', 's5', 's6'])
  })

  it('reads a group that only lists its boxes, by name', () => {
    const { groupOf, boxes } = readFlow('flowchart TD\ns1[受注] --> s2[見る]\nsubgraph g[確かめる]\ndirection TB\ns2\nend')
    expect([Object.fromEntries(groupOf), [...boxes]]).toEqual([{ s2: 'g' }, [['s1', '受注'], ['s2', '見る']]])
  })

  it('reads the words of every form of box, wherever they are written', () => {
    expect(boxesOf('s1 --> s2\ns1["受注<br/>メール"]:::wait\ns2{{"承認（課長）"}}\ns3(["終わり"])\ns4[(台帳)]')).toEqual({ s1: '受注 メール', s2: '承認（課長）', s3: '終わり', s4: '台帳' })
  })
})

describe('a picture that would stop the reading', () => {
  const full = (part: string) => `flowchart TD\ns1 ${part.repeat(Math.floor((WORK_STORY_FLOW_MAX - 20) / part.length))}`
  const many = Array.from({ length: 1_500 }, (_, i) => `a${i}`).join('&')
  it.each<[string, string]>([
    ...['[', '(', '{', '[(', '"', '|', '.', '-', '=', '~', '<', '&', ' ', '%', 's1["', 's1[a', '-.', '<br ', 'a-->'].map((p): [string, string] => [`${p} over and over`, full(p)]),
    ['closing brackets in quotes', `flowchart TD\ns1["${']'.repeat(WORK_STORY_FLOW_MAX - 100)}x"]`],
    ['every box to every box', `flowchart TD\n${many} --> ${many}`],
  ])('%s: it is over at once, and the story is still taken', (_, flow) => {
    const story = { ...GRANT, flow }
    const start = performance.now()
    expect(workStoryProblems(story)).toEqual([])
    numberCheck(story)
    compareWithBase(GRANT, story)
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it('a very detailed job of 1,000 boxes is read whole', () => {
    const flow = ['flowchart TB', ...Array.from({ length: 1_000 }, (_, i) => `s${i + 1}["${i + 1}つ目の作業を確かめて次の表に写す"]\ns${i + 1} --> s${i + 2}`).slice(0, 999), 's1000[終わり]'].join('\n')
    const story = { ...GRANT, flow, notes: Array.from({ length: 1_000 }, (_, i) => ({ at: `s${i + 1}`, text: '在庫の表と見くらべる。'.repeat(30) })) }
    expect(workStoryProblems(story)).toEqual([])
    expect([readFlow(flow).boxes.size, readFlow(flow).arrows.size]).toEqual([1_000, 999])
    expect(numberCheck(story).bare).toEqual([])
  })

  it('too many boxes or arrows is a picture that cannot be read, and nothing said is lost', () => {
    const story = { ...GRANT, flow: `flowchart TD\n${many} --> s3` }
    expect(readFlow(story.flow).boxes.size).toBe(0)
    expect(readFlow(`flowchart TD\n${many.replace(/(a\d+)&?/g, '$1[甲]\n')}`).boxes.size).toBe(0)
    expect(numberCheck(story).loose).toEqual(expect.arrayContaining(GRANT.notes.filter(n => /^s/.test(n.at))))
  })
})

describe('what changed since the base', () => {
  it('a reworked job: gone, split, merged, renamed and explained anew are told by number, the rest is not', () => {
    const changes = compareWithBase(ORDER, ORDER_NEXT)
    expect(changes).toContainEqual({ kind: 'box-gone', at: 's4', was: 's4 発注と番号写し', became: ['s10', 's11'] })
    expect(changes).toContainEqual({ kind: 'box-gone', at: 's7', was: 's7 請求を頼む', became: ['s12'] })
    expect(changes).toContainEqual({ kind: 'box-added', at: 's12', now: 's12 ⏳請求書が出る', from: ['s7', 's8'] })
    expect(changes).toContainEqual({ kind: 'box-words', at: 's3', was: 's3 ⏳承認待ち', now: 's3 ⏳課長の承認' })
    expect(changes).toContainEqual({ kind: 'notes', at: 's2>s3', was: ['10万円以上は課長。50万円以上は課長の後に部長も。'], now: ['10万円以上は、いくらでも課長だけ。'] })
    expect(changes).toContainEqual({ kind: 'open', at: 's3>s2', was: ['差し戻された時、先にカートに入れた分はどうするか'], now: [] })
    for (const at of ['s1', 's2', 's5', 's6', 's9']) expect(kinds(ORDER, ORDER_NEXT).filter(k => k.endsWith(` ${at}`))).toEqual([])
  })

  it('a condition on an arrow that changed is told, though the arrow is the same', () => {
    const now = { ...ORDER, flow: ORDER.flow.replace('|10万円以上|', '|5万円以上|') }
    expect(compareWithBase(ORDER, now)).toEqual([{ kind: 'picture' }, { kind: 'arrow-words', at: 's2>s3', was: ['10万円以上'], now: ['5万円以上'] }])
  })

  it('a second arrow between the same two boxes is told', () => {
    const now = { ...ORDER, flow: `${ORDER.flow}\n  s1 -->|急ぎ| s2` }
    expect(compareWithBase(ORDER, now)).toEqual([{ kind: 'picture' }, { kind: 'arrow-words', at: 's1>s2', was: [''], now: ['', '急ぎ'] }])
  })

  it('a change of the picture the reading cannot name is still told', () => {
    const drawn = 'sequenceDiagram\n  田中->>課長: 承認のお願い'
    expect(kinds({ ...LUNCH, flow: drawn }, { ...LUNCH, flow: drawn.replace('課長', '部長') })).toEqual(['picture'])
    expect(kinds(LUNCH, { ...LUNCH, flow: `${LUNCH.flow}\nstyle s5 stroke:#c00` })).toEqual(['picture'])
  })

  it('and it is told next to a change that could be named: the one does not hide the other', () => {
    const now = { ...ORDER, flow: ORDER.flow.replace('|10万円以上|', '|5万円以上|').replace('s5 & s6 --> join', 's5 & s6 -.-> join') }
    expect(kinds(ORDER, now)).toEqual(['picture', 'arrow-words s2>s3'])
  })

  it('a picture that cannot be read is not told as every box being gone', () => {
    expect(kinds(LUNCH, { ...LUNCH, flow: 'まだ図になっていません' })).toEqual(['picture'])
    expect(kinds({ ...LUNCH, flow: '' }, LUNCH)).toContain('box-added s1')
  })

  it.each<[string, string, string, string[]]>([
    ['a box moved to another group', 'subgraph A\ns1[a]\nend\nsubgraph B\ns2[b]\nend', 'subgraph A\nend\nsubgraph B\ns2[b]\ns1[a]\nend', ['picture', 'group A>B s1']],
    ['a group with another name: once, for all its boxes', 'subgraph g[受付]\ns1[a]\ns2[b]\nend', 'subgraph g[窓口]\ns1[a]\ns2[b]\nend', ['picture', 'group 受付>窓口 s1,s2']],
    ['a group put around', 's1[a]\ns2[b]', 'subgraph g[受付]\ns1[a]\nend\ns2[b]', ['picture', 'group >受付 s1']],
    ['a group without a name before the others: theirs are the same', 'subgraph \ns1[a]\nend', 'subgraph \ns3[c]\nend\nsubgraph \ns1[a]\nend', ['picture', 'box-added s3']],
    ['a box moved between two groups of one name', 'subgraph \ns1[a]\ns2[b]\nend\nsubgraph \ns3[c]\nend', 'subgraph \ns1[a]\nend\nsubgraph \ns3[c]\ns2[b]\nend', ['picture+']],
    ['the shape of a box alone', 's1[a] --> s2[b]', 's1[a] --> s2{b}', ['picture+']],
    ['a shape next to a change with a name', 's1[a] --> s2[b]', 's1[c] --> s2{b}', ['picture+', 'box-words s1']],
    ['the text alone: indented, an empty line, quotes, a semicolon, the lines in another order', 's1[a] --> s2[b]\ns2 --> s3[c]', '\n  s2["b"] --> s3["c"];\n\n  s1["a"]-->s2', ['picture']],
    ['the way it runs', 's1[a] --> s2[b]', 's1[a] -.-> s2[b]', ['picture+']],
    ['the lines in another order next to it', 's1[a] --> s2[b]\ns2 --> s3[d]', 's1[c]\ns2[b] --> s3[d]\ns1 --> s2', ['picture', 'box-words s1']],
  ])('%s', (_, was, now, told) => {
    const at = (flow: string) => ({ ...LUNCH, notes: [], open: [], flow: `flowchart TD\n${flow}` })
    expect(compareWithBase(at(was), at(now)).map(c => (
      c.kind === 'group' ? `group ${c.was}>${c.now} ${c.boxes}` : c.kind === 'picture' ? `picture${c.rest ? '+' : ''}` : 'at' in c ? `${c.kind} ${c.at}` : c.kind))).toEqual(told)
  })

  it('title and trouble are told, and explanations written in another order are not a change', () => {
    expect(kinds(LUNCH, { ...LUNCH, title: 'お弁当', trouble: '', notes: [...LUNCH.notes].reverse() })).toEqual(['title', 'trouble'])
    const two = [{ at: 's1', text: '甲' }, { at: 's 1', text: '乙' }]
    expect(kinds({ ...LUNCH, notes: two }, { ...LUNCH, notes: [...two].reverse() })).toEqual([])
  })

  it('an origin the base does not have is not told as one', () => {
    const now = { ...LUNCH, flow: `${LUNCH.flow}\ns5 --> s6["精算"]`, from: [{ at: 's6', was: ['s5', 's77'] }] }
    expect(compareWithBase(LUNCH, now)).toContainEqual({ kind: 'box-added', at: 's6', now: '精算', from: ['s5'] })
  })
})
