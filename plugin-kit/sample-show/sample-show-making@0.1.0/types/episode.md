---
label: 収録
version: 1
storage: server
fields:
  title:       { label: 収録, kind: text, source: file }
  producer:    { label: 担当, kind: person, source: server }
  topic:       { label: ネタ, kind: text, source: server }
  angle:       { label: 切り口, kind: text, source: server }
  guest:       { label: 出演する専門家, kind: text, source: server }
  guest_title: { label: 肩書き, kind: text, source: server }
  guest_email: { label: 出演者の連絡先, kind: text, source: server }
  record_date: { label: 収録日, kind: date, source: server }
  studio:      { label: 場所, kind: text, source: server }
links: {}
states: [topic, expert, prep, script, ready]
state_labels: { topic: ネタ, expert: 専門家, prep: 収録準備, script: 台本, ready: 収録待ち }
initial: topic
final: [ready]
actions:
  decide_topic: { label: ネタを決める, from: [topic], to: expert, who: [producer, ai], args: { topic: text, angle: text }, via: [screen, plugin, run] }
  book_guest:   { label: 出演が決まる, from: [expert], to: prep, who: [producer, ai], args: { guest: text, guest_title: text, guest_email: text, record_date: date }, via: [screen, plugin, run] }
  finish_prep:  { label: 準備ができた, from: [prep], to: script, who: [producer, ai], args: { studio: text }, via: [screen, plugin, run] }
  send_script:  { label: 台本を送った, from: [script], to: ready, who: [producer, ai], via: [screen, plugin, run] }
  set_angle:    { label: 切り口を直す, from: [topic, expert, prep, script], who: [producer, ai], args: { angle: text }, via: [screen, plugin, run] }
  back_to_topic: { label: ネタからやり直す, from: [expert, prep, script], to: topic, who: [producer], note: optional, via: [screen, plugin] }
---
# 収録

1回分の番組づくり（見本）。ネタ → 専門家 → 収録準備 → 台本 → 収録待ち と進む。
進めるのは担当と、担当の PC の AI（手順ごとの実行）。送るのはいつも担当が本体の確かめの窓で押す。
