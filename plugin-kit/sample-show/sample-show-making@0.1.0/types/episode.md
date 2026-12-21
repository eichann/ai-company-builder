---
label: 収録
version: 1
storage: server
fields:
  title:         { label: 収録, kind: text, source: file }
  producer:      { label: 担当, kind: person, source: server }
  topic:         { label: ネタ, kind: text, source: server }
  angle:         { label: 切り口, kind: text, source: server }
  guest:         { label: 出演する専門家, kind: text, source: server }
  guest_title:   { label: 肩書き, kind: text, source: server }
  guest_email:   { label: 出演者の連絡先, kind: text, source: server }
  record_date:   { label: 収録日, kind: date, source: server }
  studio:        { label: 場所, kind: text, source: server }
  studio_booked: { label: 部屋を予約した, kind: boolean, source: server }
  tech_asked:    { label: 技術の担当に頼んだ, kind: boolean, source: server }
  guide_ready:   { label: 当日の案内を渡した, kind: boolean, source: server }
  script_open:   { label: 台本（オープニング）, kind: long_text, source: server }
  script_1:      { label: 台本（第1部）, kind: long_text, source: server }
  script_2:      { label: 台本（第2部）, kind: long_text, source: server }
  script_3:      { label: 台本（第3部）, kind: long_text, source: server }
  script_close:  { label: 台本（エンディング）, kind: long_text, source: server }
links: {}
states: [topic, expert, prep, script, ready]
state_labels: { topic: ネタ, expert: 専門家, prep: 収録準備, script: 台本, ready: 収録待ち }
initial: topic
final: [ready]
actions:
  decide_topic: { label: ネタを決める, from: [topic], to: expert, who: [producer, ai], args: { topic: text, angle: text }, via: [screen, plugin, run] }
  book_guest:   { label: 出演が決まる, from: [expert], to: prep, who: [producer, ai], args: { guest: text, guest_title: text, guest_email: text, record_date: date }, via: [screen, plugin, run] }
  plan_studio:  { label: 場所の候補を書く, from: [prep], who: [producer, ai], args: { studio: text }, via: [screen, plugin, run] }
  check_prep:   { label: 準備に印をつける, from: [prep, script, ready], who: [producer], args: { studio_booked: boolean, tech_asked: boolean, guide_ready: boolean }, via: [screen, plugin] }
  finish_prep:  { label: 台本に進む, from: [prep], to: script, who: [producer, ai], via: [screen, plugin, run] }
  write_script: { label: 台本を書く, from: [script], who: [ai], args: { script_open: long_text, script_1: long_text, script_2: long_text, script_3: long_text, script_close: long_text }, via: [run] }
  edit_open:    { label: 台本を直す（オープニング）, from: [script], who: [producer, ai], args: { script_open: long_text }, via: [screen, plugin, run] }
  edit_1:       { label: 台本を直す（第1部）, from: [script], who: [producer, ai], args: { script_1: long_text }, via: [screen, plugin, run] }
  edit_2:       { label: 台本を直す（第2部）, from: [script], who: [producer, ai], args: { script_2: long_text }, via: [screen, plugin, run] }
  edit_3:       { label: 台本を直す（第3部）, from: [script], who: [producer, ai], args: { script_3: long_text }, via: [screen, plugin, run] }
  edit_close:   { label: 台本を直す（エンディング）, from: [script], who: [producer, ai], args: { script_close: long_text }, via: [screen, plugin, run] }
  send_script:  { label: 台本を送った, from: [script], to: ready, who: [producer, ai], via: [screen, plugin, run] }
  set_angle:    { label: 切り口を直す, from: [topic, expert, prep, script], who: [producer, ai], args: { angle: text }, via: [screen, plugin, run] }
  back_to_topic: { label: ネタからやり直す, from: [expert, prep, script], to: topic, who: [producer], note: optional, via: [screen, plugin] }
---
# 収録

1回分の番組づくり（見本）。ネタ → 専門家 → 収録準備 → 台本 → 収録待ち と進む。
進めるのは担当と、担当の PC の AI（手順ごとの実行）。送るのはいつも担当が本体の確かめの窓で押す。

台本は部ごとに1つの欄。1行が1つの項目で、「# 章の題」「Q 質問」「- 補足」「> 見ている人への問いかけ」、ほかはそのままの文。
部ごとに分けてあるので、人が第1部を、AI が第2部を同じ時に直しても、互いの直しは消えない。
