---
label: 応募
version: 1
storage: server
implements: [bundle]
fields:
  title:    { label: 件名, kind: text, source: file }
  owner:    { label: まとめる人, kind: person, source: server }
  purpose:  { label: 目的, kind: text, source: server }
  assignee: { label: 担当, kind: person, source: server }
  missing:  { label: 足りない書類, kind: choice, options: [letter, transcript], option_labels: { letter: 推薦状, transcript: 成績表 }, source: server }
  fee:      { label: 参加費, kind: number, source: server, money: true }
  helper:   { label: 手伝う人, kind: person, source: server }
states: [collecting, accepted, withdrawn]
initial: collecting
final: [accepted, withdrawn]
actions:
  note_missing: { label: 足りない書類を書く, who: [assignee, ai], args: { missing: choice } }
  accept:       { label: 受け付けた, from: [collecting], to: accepted, who: [assignee] }
---
# 応募
