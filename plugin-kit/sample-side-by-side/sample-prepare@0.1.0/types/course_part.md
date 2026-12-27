---
label: 準備の物
version: 1
storage: server
implements: [work]
# 見える人は、つないだ研修と同じ。これが無いと、AI は子を作れない（だれに見せるかが決まらないため、サーバーが断る）
place_follows: course
fields:
  title:         { label: 何を作るか, kind: text, source: file }
  course_key:    { label: 研修の目印, kind: text, source: server }
  part:          { label: 種類, kind: text, source: server }
  draft:         { label: できた物, kind: long_text, source: server, on_create: refuse }
  assignee:      { label: 担当, kind: person, source: server }
  requested_by:  { label: 頼んだ人, kind: person, source: server }
  next_actor:    { label: 次に動く人, kind: person, source: server }
  waiting_on:    { label: 待っている相手, kind: text, source: server }
  due:           { label: いつまでに, kind: date, source: server }
links:
  course: { label: 研修, target: course, cardinality: one, inverse: parts }
states: [making, made, dropped]
state_labels: { making: AI が作っている, made: できた, dropped: 今回はなし }
initial: making
final: [made, dropped]
actions:
  made:  { label: できた, from: [making], to: made, who: [ai], args: { draft: long_text }, via: [run] }
  write: { label: 自分で書く, from: [making, made], to: made, who: [assignee], ai_on_request: [assignee], args: { draft: long_text } }
  again: { label: AI に作り直してもらう, from: [made, dropped], to: making, who: [assignee], ai_on_request: [assignee], note: required, hand_to: assignee }
  drop:  { label: 今回はなしにする, from: [making], to: dropped, who: [assignee], note: optional }
# 途中で止まって手順がやり直された時に、同じ子を2つ作らない
unique:
  one_each: { fields: [course_key, part], say: この研修の同じ種類の物は、もうあります }
---
# 準備の物

研修のために作る物1つ。AI が1つずつ作る。人の答えを待つのは、その物だけ。
