// 1年分の見積: 部署ごとの基本料 30万円 と、1人あたりの利用料 1万5千円。割引のあとに消費税 10%。
function compute(input) {
  const base = input.departments * 300000
  const usage = input.people * 15000
  const subtotal = base + usage
  const off = Math.round(subtotal * input.discount / 100)
  const total = subtotal - off
  const tax = Math.floor(total * 0.1)
  return { base, usage, subtotal, off, total, tax, with_tax: total + tax }
}
