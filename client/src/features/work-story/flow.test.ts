import { test } from 'node:test'
import assert from 'node:assert/strict'
import { large } from '../../../tests/ui/fixtures/work-stories'
import { arrowAt, flowOf, sizesOf, withClosed, type Flow } from './flow'
import { boxAt, carried, held, whole } from './flowPaint'
import { placesOf, type FlowPlaces, type Rect } from './flowPlaces'

const read = (lines: string) => flowOf(`flowchart TD\n${lines}`)
const placed = (...flows: Flow[]) => placesOf(sizesOf(...flows))
const at = (flow: Flow, id: string) => [...flow.boxes, ...flow.groups].find(b => b.id === id)!.at
const rect = (places: FlowPlaces, flow: Flow, id: string): Rect => places.boxes.get(at(flow, id)) ?? places.groups.get(at(flow, id))!
const apart = (a: Rect, b: Rect) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height

const GROUPED = 's1[受ける] --> s2\nsubgraph g1[確かめる]\ns2{見る} -->|よい| s3[控える]\nsubgraph g2[電話]\ns4[かける]\nend\ns2 -->|だめ| s4\nend\ns3 --> s5[送る]\ns4 --> s5\ns5 -->|戻る| s2'

void test('a closed group is one box, and what goes in or out of it is its own; what is inside it is not drawn', () => {
  const closed = withClosed(read(GROUPED), new Set(['g1', 'g2']))
  assert.deepEqual(closed.boxes.map(b => [b.id, b.holds]), [['s1', undefined], ['g1', 3], ['s5', undefined]])
  assert.deepEqual(closed.arrows, [{ from: 's1', to: 'g1', words: '' }, { from: 'g1', to: 's5', words: '' }, { from: 's5', to: 'g1', words: '戻る' }])
  assert.deepEqual(closed.groups, [])
})

void test('two conditions from one box to another are told together, on one arrow', () => {
  assert.deepEqual(read('s1 -->|急ぎ| s2\ns1 -->|大口| s2').arrows, [{ from: 's1', to: 's2', words: '急ぎ・大口' }])
})

void test('every box stands in its group and apart from the others, and every arrow has a way, however large the flow is', () => {
  for (const flow of [read(GROUPED), flowOf(large(100).flow), flowOf(large(300).flow)]) {
    const places = placed(flow)
    const boxes = flow.boxes.map(b => rect(places, flow, b.id))
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b, j) => assert.ok(apart(a, b), `${flow.boxes[i].id} and ${flow.boxes[i + 1 + j].id} stand over each other`)))
    for (const b of [...flow.boxes, ...flow.groups]) {
      const outer = 'group' in b ? b.group : b.in
      if (outer !== null) assert.ok(inside(rect(places, flow, b.id), rect(places, flow, outer)), `${b.id} is out of ${outer}`)
    }
    for (const a of flow.arrows) assert.ok(places.arrows.has(arrowAt(at(flow, a.from), at(flow, a.to))), `${a.from} to ${a.to}`)
  }
})

void test('a long flow is folded to use the width; a short one stays one line down', () => {
  const places = placed(flowOf(large(300).flow))
  assert.ok(places.height / places.width < 2 && places.width / places.height < 2, `${places.width} by ${places.height}`)
  const short = read('s1 --> s2\ns2 --> s3')
  assert.equal(new Set(short.boxes.map(b => { const r = rect(placed(short), short, b.id); return r.x + r.width / 2 })).size, 1)
})

void test('in two versions put together a box has one place, but one that went to another group stands where it was in each', () => {
  const now = read('s1[受ける] --> s9[新しい段]\ns9 --> s2[送る]\nsubgraph g1[控え]\ns3[綴じる]\nend\ns2 --> s3')
  const before = read('s1[受ける] --> s2[送る]\nsubgraph g1[控え]\ns3[綴じる]\ns2\nend\ns2 --> s3')
  const places = placed(now, before)
  assert.equal(at(now, 's1'), at(before, 's1'))
  assert.equal(at(now, 's3'), at(before, 's3'))
  const group = rect(places, now, 'g1')
  assert.ok(inside(rect(places, before, 's2'), group))
  assert.ok(apart(rect(places, now, 's2'), group))
})

void test('a box put in while talking moves no other sideways', () => {
  const text = large(300).flow
  const more = text.replace('s152["', 's301["足した段"]\ns152["').replace('s151 --> s152', 's151 --> s301\ns301 --> s152')
  const [was, is] = [flowOf(text), flowOf(more)]
  assert.equal(is.boxes.length, 301)
  const [a, b] = [placed(was), placed(is)]
  for (const box of was.boxes) assert.ok(Math.abs(rect(a, was, box.id).x - rect(b, is, box.id).x) < 8, box.id)
})

void test('a flow with arrows everywhere is ordered by some of them only, so that it cannot take the memory; none is lost', () => {
  let seed = 7
  const any = () => `s${1 + ((seed = (seed * 16807) % 2147483647) % 500)}`
  const ways = new Map(Array.from({ length: 1000 }, () => ({ from: any(), to: any(), width: 0 })).map(a => [arrowAt(a.from, a.to), a]))
  const places = placesOf({ boxes: Array.from({ length: 500 }, (_, i) => ({ id: `s${i + 1}`, width: 100, height: 44, group: null })), arrows: [...ways.values()], groups: [] })
  assert.equal(places.arrows.size, ways.size)
  const straight = [...places.arrows.values()].filter(a => a.points.length === 2).length
  assert.ok(straight > 0 && straight < ways.size, `${straight} of ${ways.size}`)
})

void test('what is pressed is what is seen there: a box, a closed group, an open group by its name', () => {
  const flow = withClosed(read(GROUPED), new Set(['g2']))
  const places = placed(flow)
  const view = { scale: 0.5, x: 30, y: 10 }
  const press = (r: Rect, x: number, y: number) => boxAt(flow, places, view, { x: (r.x + x) * view.scale + view.x, y: (r.y + y) * view.scale + view.y })
  assert.deepEqual(press(rect(places, flow, 's2'), 20, 10), { box: 's2' })
  assert.deepEqual(press(rect(places, flow, 'g2'), 20, 10), { group: 'g2' })
  assert.deepEqual(press(rect(places, flow, 'g1'), 6, 6), { group: 'g1' })
  assert.equal(press(rect(places, flow, 's1'), -40, 0), null)
})

void test('the flow is never lost out of sight, and what was in the middle stays there when the flow is placed anew', () => {
  const size = { width: 600, height: 400 }
  const [was, is] = [read(GROUPED), read(`s8[前の段] --> s1\n${GROUPED}`)]
  const [a, b] = [placed(was), placed(is)]
  const lost = held({ scale: 1, x: 99_999, y: -99_999 }, a, size)
  assert.ok(lost.x < size.width && lost.y + a.height > 0)
  const all = whole(a, size)
  assert.ok(all.x >= 0 && all.x + a.width * all.scale <= size.width + 1 && a.height * all.scale <= size.height + 1)
  const s2 = rect(a, was, 's2')
  const view = { scale: 1, x: size.width / 2 - s2.x - s2.width / 2, y: size.height / 2 - s2.y }
  const next = carried(view, a, b, size)
  assert.ok(Math.abs(next.y + rect(b, is, 's2').y - (view.y + s2.y)) < 1)
})
