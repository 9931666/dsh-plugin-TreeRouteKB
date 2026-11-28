// 验证：DDL → 数据库地图 → 路由查询能否正确指到表。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { importDdl } from '../../lib/dbimport.js'
import { renderQueryResult } from '../../lib/render.js'
import { routeQuery } from '../../lib/route.js'
import { openStore } from '../../lib/store.js'

const DATA_DIR = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-dbtest'

for (const [file, title] of [
  ['dev/samples/sql/mysql-shop.sql', '电商系统'],
  ['dev/samples/sql/postgres-cms.sql', '内容管理系统'],
]) {
  console.log('='.repeat(70))
  console.log(`导入：${title}`)
  console.log('='.repeat(70))

  const sql = readFileSync(file, 'utf8')
  const result = await importDdl({
    sqlText: sql,
    dataDir: join(DATA_DIR, title),
    title,
  })

  console.log(`表 ${result.tables} 张，业务域 ${result.domains} 个，片段 ${result.chunks} 个，耗时 ${result.elapsed_ms}ms`)
  if (result.errors.length) result.errors.forEach((e) => console.log(`  ! ${e}`))

  const store = openStore(result.db_path)

  // 看生成的地图结构
  const root = store.rootNode()
  console.log(`\n--- 地图结构 ---`)
  for (const domain of store.childrenOf(root.id)) {
    console.log(`  ${domain.title}  (${domain.fileCount} 张表)`)
    console.log(`    能力: ${domain.capability.slice(0, 4).join('、')}`)
    for (const leaf of store.childrenOf(domain.id)) {
      console.log(`      - ${leaf.title}`)
    }
  }

  // 路由查询测试
  const QUERIES = title === '电商系统'
    ? ['用户下单后可以退款吗', '商品库存怎么查', '订单里买了什么商品']
    : ['文章的作者是谁', '一篇文有多个标签吗', '评论存在哪张表']

  console.log(`\n--- 路由查询 ---`)
  for (const q of QUERIES) {
    const r = routeQuery(store, q)
    const path = r.navigation.filter((n) => n.chosen).map((n) => n.chosen).join(' → ')
    const tables = r.hits.map((h) => h.path).join(', ')
    console.log(`\n【${q}】`)
    console.log(`  路径: ${path || '(未命中)'}`)
    console.log(`  命中表: ${tables || '(无)'}`)
    if (r.hits[0]) {
      const snippet = r.hits[0].snippet.replace(/\s+/g, ' ').slice(0, 120)
      console.log(`  内容: ${snippet}`)
    }
  }

  store.close()
  console.log()
}
