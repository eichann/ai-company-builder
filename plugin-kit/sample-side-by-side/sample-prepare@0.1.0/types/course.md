---
label: 研修
version: 1
storage: server
implements: [work]
fields:
  title:         { label: 研修の名前, kind: text, source: file }
  brief:         { label: 決まっている事, kind: long_text, source: server }
  assignee:      { label: 担当, kind: person, source: server }
  requested_by:  { label: 頼んだ人, kind: person, source: server }
  next_actor:    { label: 次に動く人, kind: person, source: server }
  waiting_on:    { label: 待っている相手, kind: text, source: server }
  due:           { label: いつまでに, kind: date, source: server }
states: [dividing, to_fill, gathering, settled, cancelled]
state_labels: { dividing: AI が分けている, to_fill: 決まっている事を足す番, gathering: 作っている, settled: 準備できた, cancelled: 取りやめ }
initial: dividing
final: [settled, cancelled]
actions:
  # 分けた記録を全部作り終えた最後に動かす。途中で止まれば「AI が分けている」のままで、続きからやり直される
  divided:       { label: 分け終えた, from: [dividing], to: gathering, who: [ai], hand_to: assignee, via: [run] }
  cannot_divide: { label: 分けられない, from: [dividing], to: to_fill, who: [ai], note: required, hand_to: assignee, via: [run] }
  fill:          { label: 決まっている事を足す, from: [to_fill], to: dividing, who: [assignee], ai_on_request: [assignee], args: { brief: long_text }, hand_to: assignee }
  settle:        { label: 全部見た。この準備で進める, from: [gathering], to: settled, who: [assignee], decision: true }
  cancel:        { label: 取りやめる, from: [dividing, to_fill, gathering], to: cancelled, who: [assignee], note: optional }
---
# 研修

研修1回。準備する物は「準備の物」に1つずつ分ける。
