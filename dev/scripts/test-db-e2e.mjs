// 端到端验证：数据库导入工具 → 查询能否回答问题。
process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-e2e'

import { readFileSync } from 'node:fs'

import { importDdl } from '../../lib/dbimport.js'
import { libraryDir, upsertLibrary } from '../../lib/config.js'
import { query } from '../../lib/tree.js'
import { renderQueryResult } from '../../lib/render.js'

const CASES = [
  { file: 'dev/samples/sql/mysql-shop.sql', title: '电商系统', libId: 'db-e2e-shop' },
  { file: 'dev/samples/sql/postgres-cms.sql', title: '内容管理', libId: 'db-e2e-cms' },
]

for (const c of CASES) {
  const sql = readFileSync(c.file, 'utf8')
  const dataDir = libraryDir(c.libId)
  const r = await importDdl({ sqlText: sql, dataDir, title: c.title })

  upsertLibrary({
    library_id: r.library_id,
    library_path: `数据库：${c.title}`,
    data_dir: r.data_dir,
    library_class: 'small',
    depth: 'standard',
    allow_slice: true,
    files: r.tables,
    chunks: r.chunks,
    partitions: r.domains,
    total_bytes: 0,
    schema_version: 1,
    built_at: new Date().toISOString(),
    elapsed_ms: r.elapsed_ms,
    kind: 'database',
  })
  console.log(`已导入「${c.title}」：${r.tables} 表 / ${r.domains} 域`)
}

console.log('\n' + '='.repeat(64))
console.log('用 trkb_query 回答真实问题')
console.log('='.repeat(64))

const QUERIES = [
  { lib: '电商系统', q: '订单和退款是怎么关联的' },
  { lib: '电商系统', q: '商品库存存在哪张表' },
  { lib: '电商系统', q: '用户下单后可以退款吗' },
  { lib: '电商系统', q: '订单里买了什么商品' },
  { lib: '内容管理', q: '文章的作者存在哪' },
  { lib: '内容管理', q: '评论和文章怎么关联' },
]

for (const { lib, q } of QUERIES) {
  const res = query({ question: q, libraryId: lib, mode: 'route' })
  console.log(`\n【${q}】  ← ${lib}`)
  const path = res.navigation.filter((n) => n.chosen).map((n) => n.chosen).join(' → ')
  console.log(`  路由: ${path}`)
  if (res.hits.length === 0) {
    console.log('  未命中')
    continue
  }
  for (const h of res.hits.slice(0, 2)) {
    const rel = (h.snippet.match(/关联：[\s\S]*?(?=\n\n|唯一|索引|$)/) ?? [])[0]
      ?? (h.snippet.match(/主键：[^\n]*/) ?? [])[0]
      ?? ''
    console.log(`  · ${h.path}`)
    if (rel) console.log(`    ${rel.replace(/\s+/g, ' ').slice(0, 100)}`)
  }
}
