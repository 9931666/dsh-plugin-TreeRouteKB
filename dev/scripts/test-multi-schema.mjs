// 验证多 schema 的分层与路由。
import { readFileSync } from 'node:fs'

import { importDdl } from '../../lib/dbimport.js'
import { routeQuery } from '../../lib/route.js'
import { openStore } from '../../lib/store.js'

const sql = readFileSync('dev/samples/sql/multi-schema.sql', 'utf8')
const dataDir = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-multi'

const r = await importDdl({ sqlText: sql, dataDir, title: '多库系统' })
console.log(`表 ${r.tables} / 视图 ${r.views} / 域 ${r.domains} / 片段 ${r.chunks}`)
if (r.errors.length) r.errors.forEach((e) => console.log(`  ! ${e}`))

const store = openStore(r.db_path)
const root = store.rootNode()

console.log('\n=== 地图结构（多 schema 应有中间层）===')
function dump(node, depth) {
  const pad = '  '.repeat(depth)
  console.log(`${pad}${node.title}${node.fileCount ? `  (${node.fileCount})` : ''}`)
  for (const child of store.childrenOf(node.id)) dump(child, depth + 1)
}
dump(root, 0)

console.log('\n=== 路由查询 ===')
const QUERIES = [
  '商品库存还剩多少',
  '用户有哪些角色',
  '每天的销售额怎么算',
  '订单里买了哪些商品',
]

for (const q of QUERIES) {
  const res = routeQuery(store, q)
  const path = res.navigation.filter((n) => n.chosen).map((n) => n.chosen).join(' → ')
  console.log(`\n【${q}】`)
  console.log(`  路径: ${path || '(未命中)'}`)
  for (const h of res.hits.slice(0, 2)) {
    console.log(`  · ${h.path}`)
  }
}

store.close()
const { rmSync } = await import('node:fs')
rmSync(dataDir, { recursive: true, force: true })
