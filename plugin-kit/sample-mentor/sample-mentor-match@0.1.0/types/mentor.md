---
label: メンター
version: 1
storage: server
fields:
  title:      { label: 名前, kind: text, source: file }
  skills:     { label: 得意な分野, kind: text, source: server }
  hours_free: { label: 今月空いている時間, kind: number, source: server }
  rating:     { label: 評価（5点満点）, kind: number, source: server }
states: [active, resting]
state_labels: { active: 受けられる, resting: お休み中 }
initial: active
final: []
actions:
  rest:   { label: お休みにする, from: [active], to: resting, who: [admin], via: [screen] }
  resume: { label: 受けられるに戻す, from: [resting], to: active, who: [admin], via: [screen] }
---
# メンター

研修や相談を受けるメンター（見本）。得意な分野は「、」で区切って書く。お休み中の人は候補に出さない。
