// 演示查询：三档库各查一次，显式指定库。
process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/samples/.trkb-demo'

import { listLibraries } from '../lib/config.js'
import { query } from '../lib/tree.js'

// 按路径找库 ID，避免依赖「默认取最新」这个有歧义的行为
const libs = listLibraries()
const byTier = {}
for (const l of libs) {
  const tier = l.library_path.split(/[\\/]/).pop()
  byTier[tier] = l.library_id
}
console.log('库映射:', byTier)

const CASES = [
  { tier: 'small', q: '红黑树的五条性质' },
  { tier: 'middle', q: '数据库事务的隔离级别' },
  { tier: 'large', q: 'TCP 为什么需要三次握手' },
]

for (const { tier, q } of CASES) {
  const res = query({ question: q, libraryId: byTier[tier], mode: 'route' })
  console.log(`\n【${tier} 库】${q}`)
  console.log(`  导航：${res.navigation.filter((n) => n.chosen).map((n) => n.chosen).join(' → ') || '(无)'}`)
  console.log(`  命中 ${res.hits.length} 条 / 约 ${res.tokens_used} token`)
  for (const h of res.hits.slice(0, 2)) {
    console.log(`    · ${h.path}`)
    console.log(`      ${h.snippet.slice(0, 70).replace(/\s+/g, ' ')}…`)
  }
}
