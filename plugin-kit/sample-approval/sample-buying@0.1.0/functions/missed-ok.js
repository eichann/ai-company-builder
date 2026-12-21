// 「OK は要らない」 written on a purchase the rule says needs one, already past the OK. The server does not stop such a
// write (kit README 「サーバーが守ること・守らないこと」), so it is found and shown. It uses the limit of today.
function compute(input, rows) {
  const inUse = rows.order_rule.filter(r => r.state === 'active')
  if (inUse.length !== 1) throw new Error('使っている「購入の決まり」を1件だけにしてください')
  const past = ['writing', 'ready', 'ordered']
  const found = rows.purchase.filter(r => past.includes(r.state) && r.fields.level !== 'over' && !(r.fields.amount <= inUse[0].fields.limit))
  return { found: found.map(r => ({ purchase: r.id, amount: r.fields.amount })) }
}
