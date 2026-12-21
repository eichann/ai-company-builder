---
label: 案件
version: 1
implements: [bundle]
storage: server
fields:
  title:          { label: 件名, kind: text, source: file }
  customer:       { label: お客さま, kind: text, source: server }
  purpose:        { label: 相談の中身, kind: text, source: server }
  stage:          { label: 段階, kind: choice, options: [first_talk, proposal, quoted, closing], option_labels: { first_talk: 初回の商談, proposal: 提案, quoted: 見積の返事待ち, closing: 最後の詰め }, source: server }
  confidence:     { label: 確度, kind: choice, options: [a, b, c], option_labels: { a: A, b: B, c: C }, source: server }
  amount:         { label: 金額, kind: number, source: server }
  next_step:      { label: 次のアクション, kind: text, source: server }
  next_due:       { label: 次のアクションの日, kind: date, source: server }
  close_date:     { label: 受注予定日, kind: date, source: server }
  decision_maker: { label: 決裁者, kind: text, source: server }
  budget:         { label: 予算, kind: text, source: server }
  scope:          { label: 対象の部署, kind: text, source: server }
  contact:        { label: お客さまの窓口, kind: text, source: server }
  assignee:       { label: 担当, kind: person, source: server }
  owner:          { label: 責任者, kind: person, source: server }
  quote_departments: { label: 見積の部署の数, kind: number, source: server }
  quote_people:   { label: 見積の人数, kind: number, source: server }
  quote_discount: { label: 割引（%）, kind: number, source: server }
  quote_state:    { label: 見積, kind: choice, options: [draft, decided], option_labels: { draft: まだ決まっていない, decided: 決まった }, source: server }
states: [open, won, lost]
state_labels: { open: 進めている, won: 受注, lost: 失注 }
initial: open
final: [won, lost]
actions:
  save_quote: { label: 見積を決める, from: [open], who: [assignee], args: { quote_departments: number, quote_people: number, quote_discount: number, quote_state: choice, amount: number }, via: [screen, plugin] }
  thanks_sent: { label: お礼と見積を送った, from: [open], who: [assignee, ai], args: { stage: choice, next_step: text, next_due: date }, via: [screen, run] }
  win:        { label: 受注にする, from: [open], to: won, who: [assignee, role:sales_manager], decision: true, via: [screen, plugin] }
  lose:       { label: 失注にする, from: [open], to: lost, who: [assignee, role:sales_manager], note: required, via: [screen, plugin] }
---
# 案件

商談が終わると、会社の PC の AI が議事録を読んで、確度・次のアクション・金額などを直す。人は画面で見て、違えば直すか戻す。
金額は確定のお金ではなく見込みなので、自動で書く。お客さまに出す見積の割引が 15% を超えるときは、営業の責任者の承認が要る。
