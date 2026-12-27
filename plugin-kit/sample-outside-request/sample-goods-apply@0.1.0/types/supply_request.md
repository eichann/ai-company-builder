---
label: 備品の購入申請
version: 1
storage: server
implements: [work]
# 社内の OK: 仕事ごとに変える所（要らない仕事は、この rules と plugin.yaml の approver を消す）。other: は、頼んだ本人の OK を数えない印
rules:
  big_needs_ok:     { when: { amount: { gte: 100000 } }, ok_by: "other:role:approver", say: 10万円以上は、購入の承認者の OK が要ります }
  sent_with_amount: { when: { applied_on: { gte: "2000-01-01" } }, need: { amount: { filled: true } }, say: 出す前に、金額を入れてください }
fields:
  title:          { label: 買う物, kind: text, source: file }
  # 申請の中身: 仕事ごとに変える所（ui/words.js の contents・plugin.yaml の create・steps/apply.md も同じ欄にする）
  amount:         { label: 金額, kind: number, source: server }
  place:          { label: 受け取る場所, kind: text, source: server }
  reason:         { label: 使う理由, kind: long_text, source: server }
  # サイトに出ている状態: 仕事ごとに変える所。見出しと言葉は、サイトに書いてあるとおりに写す（../../README.md の3）
  site_state:
    label: サイトの状態
    kind: choice
    source: server
    on_create: refuse
    options: [waiting, approved, returned, withdrawn]
    option_labels: { waiting: 承認待ち, approved: 承認, returned: 差し戻し, withdrawn: 取り下げ }
    seen_on_site:
      key: number
      page: site_page
      at: site_seen_at
      action: look_at_site
      words: { waiting: [承認待ち], approved: [承認済み], returned: [差し戻し], withdrawn: [取り下げ済み] }
      state_heading: [状態]
      key_heading: [受付番号]
      lists: ["https://request.acb-twin.test/requests"]
      means: { waiting: waiting, approved: done, returned: cannot_go_on, withdrawn: cannot_go_on }
      turn: { step: [現在の段階], who: [現在の承認者] }
      route: { step: [段階], who: [承認者] }
  # ここから下は、どの申請でも同じ
  site_page:      { label: サイトのページ, kind: text, source: server }
  site_seen_at:   { label: サイトの状態を見た日時, kind: datetime, source: server, on_create: refuse }
  assignee:       { label: 担当, kind: person, source: server }
  requested_by:   { label: 頼んだ人, kind: person, source: server }
  next_actor:     { label: 次に動く人, kind: person, source: server }
  waiting_on:     { label: 待っている相手, kind: text, source: server }
  due:            { label: いつまでに, kind: date, source: server }
  prepared_on:    { label: 用意した日, kind: date, source: server }
  sent_to:        { label: 出した先, kind: text, source: server }
  number:         { label: 番号, kind: text, source: server, on_create: refuse }
  applied_on:     { label: 出した日, kind: date, source: server, on_create: refuse }
  applicant:      { label: 出した人, kind: person, source: server, on_create: refuse }
  numbers_before: { label: 前の番号, kind: text, source: server, on_create: refuse }
  seen_at:        { label: 最後に状況を見た日時, kind: datetime, source: server, on_create: refuse }
  return_reason:  { label: 差し戻しの理由, kind: long_text, source: server, on_create: refuse }
states: [preparing, confirming, applied, returned, approved, withdrawn]
state_labels: { preparing: 準備中, confirming: 届いたか確かめ中, applied: 申請中, returned: 差し戻し, approved: 承認, withdrawn: 取り下げ }
initial: preparing
final: [approved, withdrawn]
actions:
  # ai_on_request: 担当が相談で頼めば、担当の AI が代わりに押せる（自動で進む AI は押せない）。引き継ぎは役割の人の操作なので、書けない
  # 申請の中身: 仕事ごとに変える所
  set_contents:  { label: 申請の中身を直す, from: [preparing], who: [assignee], ai_on_request: [assignee], args: { amount: number, place: text, reason: long_text }, optional: [amount, place, reason], via: [screen, plugin] }
  # 出す: 送る前に「届いたか確かめ中」へ移す。途中で止まっても、確かめるまで次は出せない
  start_sending: { label: サイトに入れ始める, from: [preparing], to: confirming, who: [assignee, ai], args: { applied_on: date, applicant: person }, optional: [applicant], hand_to: assignee, via: [screen, plugin, run] }
  # 出すたびに seen_at も入れる: 前に出した時の「最後に見た日時」を、今の申請の物として見せない
  arrived:       { label: 届いていた, from: [confirming], to: applied, who: [assignee, ai], args: { number: text, seen_at: datetime }, hand_to: assignee, via: [screen, plugin, run] }
  # 「届いていない」と言えるのは、サイトを見た人だけ。AI が自分からは押せない。担当が頼めば押せる
  not_arrived:   { label: 届いていなかった, from: [confirming], to: preparing, who: [assignee], ai_on_request: [assignee], hand_to: assignee, via: [screen, plugin] }
  sent_myself:   { label: 自分でサイトで出した, from: [preparing], to: applied, who: [assignee], ai_on_request: [assignee], args: { number: text, applied_on: date, seen_at: datetime, applicant: person }, optional: [applicant], hand_to: assignee, via: [screen, plugin] }
  # サイトに出ている状態を残すだけ。申請の状態は動かさない（動かすのは、下の人の操作）
  # who に担当も書く。AI だけにすると「申請中」が AI の番になり、担当の「あなたの番」から消える
  # via に run は書かない。サイトに入れる手順の AI が、見に行かずに書けてしまう
  look_at_site:  { label: サイトで状況を見る, from: [applied], who: [assignee, ai], args: { site_state: choice, site_seen_at: datetime }, via: [screen] }
  # サイトで見た状況: 人が見て押す
  still_waiting: { label: まだ待っている, from: [applied], who: [assignee], ai_on_request: [assignee], args: { seen_at: datetime }, via: [screen, plugin] }
  approved:      { label: 承認された, from: [applied], to: approved, who: [assignee], ai_on_request: [assignee], args: { seen_at: datetime }, via: [screen, plugin] }
  returned:      { label: 差し戻された, from: [applied], to: returned, who: [assignee], ai_on_request: [assignee], args: { return_reason: long_text, seen_at: datetime }, hand_to: assignee, via: [screen, plugin] }
  # 出した後。出し直す時は、番号を空（''）にして「前の番号」へ移す: 残っていると、次の申請に催促を付けられない
  fix_again:     { label: 直して出し直す, from: [returned], to: preparing, who: [assignee], ai_on_request: [assignee], args: { numbers_before: text, number: text }, hand_to: assignee, via: [screen, plugin] }
  fix_number:    { label: 番号と出した日を直す, from: [applied, returned], who: [assignee], ai_on_request: [assignee], args: { number: text, applied_on: date }, optional: [number, applied_on], via: [screen, plugin] }
  withdraw:      { label: 取り下げた, from: [preparing, applied, returned], to: withdrawn, who: [assignee], ai_on_request: [assignee], note: optional, via: [screen, plugin] }
  # 終わりの押し間違いを戻す。「申請中」に戻るだけなので、もう一度送られることはない。番号が要る: 一度も出していない物を「申請中」にしない
  mistaken:      { label: 押し間違いを戻す, from: [approved, withdrawn], to: applied, who: [assignee], ai_on_request: [assignee], args: { number: text, applied_on: date }, hand_to: assignee, via: [screen, plugin] }
  take_over:     { label: 引き継ぐ, from: [preparing, confirming, applied, returned], who: ["role:desk"], args: { assignee: person }, hand_to: assignee, notify: [assignee], via: [screen, plugin] }
---
# 備品の購入申請

外のサイトに出す申請1件。出したあとは、承認・差し戻し・取り下げのどれかを待つ。
「届いたか確かめ中」は、送ったかもしれないが、届いたとまだ言えない間。確かめるまで、もう一度は出せない。
番号は出した日と一緒に見る。直して出し直すと、前の番号は「前の番号」に残る。
