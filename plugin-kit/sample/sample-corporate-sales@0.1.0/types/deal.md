---
label: 案件
version: 1
implements: [bundle]
storage: server
fields:
  title:      { label: 件名, kind: text, source: file }
  confidence: { label: 確度, kind: choice, options: [a, b, c], option_labels: { a: A（高）, b: B（中）, c: C（低） }, source: server }
  next_step:  { label: 次のアクション, kind: text, source: server }
  close_date: { label: 受注予定日, kind: date, source: server }
  amount:     { label: 金額, kind: number, source: server, money: true }
  assignee:   { label: 担当, kind: person, source: server }
  owner:      { label: 責任者, kind: person, source: server }
  purpose:    { label: なんのため, kind: text, source: server }
links:
  customer:   { label: 顧客, target: customer, cardinality: one, inverse: deals }
states: [open, after_meeting, won, lost]
state_labels: { open: 進めている, after_meeting: 打ち合わせのあと, won: 受注, lost: 失注 }
initial: open
final: [won, lost]
actions:
  meeting_held:         { label: 打ち合わせをした, from: [open], to: after_meeting, who: [assignee, ai], via: [screen, plugin] }
  finish_after_meeting: { label: 打ち合わせの反映を終える, from: [after_meeting], to: open, who: [ai], args: { next_step: text } }
  take_back:            { label: 自分で反映する, from: [after_meeting], to: open, who: [assignee], via: [screen, plugin] }
  cannot_reflect:       { label: 反映できずに担当へ渡す, from: [after_meeting], to: open, who: [ai], note: required }
  set_next:             { label: 次のアクションを決める, from: [open], who: [assignee, ai], args: { next_step: text }, via: [screen, plugin, run] }
  set_confidence:       { label: 確度を変える, from: [open], who: [assignee], args: { confidence: choice }, via: [screen, plugin] }
  win:                  { label: 受注にする, from: [open], to: won, who: [assignee, role:sales_manager], decision: true, via: [screen, plugin] }
  lose:                 { label: 失注にする, from: [open], to: lost, who: [assignee, role:sales_manager], note: required, via: [screen, plugin] }
  reopen:               { label: 進めている状態に戻す, from: [won, lost], to: open, who: [role:sales_manager], note: required }
---
# 案件

見本の案件。打ち合わせをしたら（会議の要約が読まれて案件につながったときは、本体が AI として押す）「打ち合わせのあと」になり、会社の PC の AI が中身を反映して「進めている」に戻す。
会議の要約が無いときは、AI が理由を書いて「反映できずに担当へ渡す」。AI が止まったときは担当が「自分で反映する」で引き取る。受注・失注は担当か営業の責任者。金額は承認のお願いでしか変わらない。
