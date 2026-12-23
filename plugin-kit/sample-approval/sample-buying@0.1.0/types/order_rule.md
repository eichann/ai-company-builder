---
label: 購入の決まり
version: 1
storage: server
fields:
  title:       { label: 名前, kind: text, source: file }
  limit:       { label: OK なしで買える金額, kind: number, source: server }
  approver:    { label: OK を出す人, kind: person, source: server }
  coordinator: { label: 担当, kind: person, source: server }
states: [draft, active, retired]
state_labels: { draft: 準備中, active: 使っている, retired: 使うのをやめた }
initial: draft
final: [retired]
actions:
  start: { label: この決まりを使う, from: [draft], to: active, who: ["role:manager"], via: [screen, plugin] }
  set_limit: { label: 金額の決まりを直す, from: [draft, active], who: ["role:manager"], args: { limit: number }, via: [screen, plugin] }
  set_people: { label: 承認者と担当を決める, from: [draft, active], who: ["role:manager"], args: { approver: person, coordinator: person }, via: [screen] }
  retire: { label: 使うのをやめる, from: [active], to: retired, who: ["role:manager"], via: [screen] }
---
# 購入の決まり

会社ごとの数字と人をここに1件だけ持つ。使われるのは、承認者が「この決まりを使う」を押した1件だけ。
