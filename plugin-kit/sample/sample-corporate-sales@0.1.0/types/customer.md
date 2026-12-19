---
label: 顧客
version: 1
implements: [counterpart]
storage: server
fields:
  title:            { label: 会社名, kind: text, source: file }
  counterpart_kind: { label: 会社か人か, kind: choice, options: [company, person], option_labels: { company: 会社, person: 人 }, source: server }
  domain:           { label: ドメイン, kind: text, source: server }
  email:            { label: メール, kind: text, source: server }
states: [active]
---
# 顧客

案件の相手の会社（見本）。
