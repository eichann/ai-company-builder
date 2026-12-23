// Whether the amount needs an OK, by the one rule in use. No rule, or two: stop rather than guess.
function compute(input, rows) {
  const inUse = rows.order_rule.filter(r => r.state === 'active')
  if (inUse.length !== 1) throw new Error('使っている「購入の決まり」を1件だけにしてください')
  const limit = inUse[0].fields.limit
  if (typeof limit !== 'number') throw new Error('「購入の決まり」に、OK なしで買える金額を入れてください')
  return { level: input.amount > limit ? 'over' : 'standard', limit }
}
