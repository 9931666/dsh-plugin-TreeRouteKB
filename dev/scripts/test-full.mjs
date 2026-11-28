// 验证视图、存储过程、表规模能否被完整索引与路由。
import { readFileSync } from 'node:fs'

import { importDdl } from '../../lib/dbimport.js'
import { renderQueryResult } from '../../lib/render.js'
import { routeQuery } from '../../lib/route.js'
import { openStore } from '../../lib/store.js'

const rowEstimates = new Map([
  ['customers', 42000],
  ['orders', 1800000],
  ['payments', 1750000],
])

const sql = readFileSync('dev/samples/sql/full-schema.sql', 'utf8')
const dataDir = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-full'

const r = await importDdl({ sqlText: sql, dataDir, title: '客户订单系统', rowEstimates })
console.log(`表 ${r.tables} / 视图 ${r.views} / 存储过程 ${r.routines} / 域 ${r.domains} / 片段 ${r.chunks}`)
if (r.errors.length) r.errors.forEach((e) => console.log(`  ! ${e}`))

const store = openStore(r.db_path)
const root = store.rootNode()

console.log('\n=== 完整地图 ===')
for (const domain of store.childrenOf(root.id)) {
  console.log(`  ${domain.title}  ｜能力: ${domain.capability.slice(0, 3).join('、')}`)
  for (const leaf of store.childrenOf(domain.id)) {
    console.log(`    - ${leaf.title}`)
  }
}

console.log('\n=== 路由查询 ===')
const QUERIES = [
  '客户的累计消费怎么算',
  '哪些订单已经付款了',
  '订单和支付怎么关联',
  '怎么批量关闭订单',
]

for (const q of QUERIES) {
  const res = routeQuery(store, q)
  const path = res.navigation.filter((n) => n.chosen).map((n) => n.chosen).join(' → ')
  console.log(`\n【${q}】`)
  console.log(`  路径: ${path || '(未命中)'}`)
  for (const h of res.hits.slice(0, 3)) {
    const s = h.snippet.replace(/\s+/g, ' ')
    console.log(`  · ${h.path}`)
    console.log(`    ${s.slice(0, 110)}`)
  }
}

store.close()

const { rmSync } = await import('node:fs')
rmSync(dataDir, { recursive: true, force: true })
