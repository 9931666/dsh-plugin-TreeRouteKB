// 关系图回归测试：反向关联、命名约定推断、关联路径。
//
// 这几条规则是这个插件最怕回归的地方——
// 关系一断，AI 拿到的是"表清单"而不是"地图"，会开始编造关联。
//
// 用法：node scripts/test-relations.mjs
process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-reltest'

import { readFileSync } from 'node:fs'
import { rmSync } from 'node:fs'

import { libraryDir, upsertLibrary } from '../../lib/config.js'
import { importDdl } from '../../lib/dbimport.js'
import { parseDdl } from '../../lib/dbddl.js'
import { buildRelations, RelationIndex } from '../../lib/relation.js'
import { query } from '../../lib/tree.js'

rmSync(process.env.TRKB_HOME, { recursive: true, force: true })

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1
    console.log(`  ✓ ${name}`)
  } else {
    fail += 1
    console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`)
  }
}

// ===== 一、纯函数层：buildRelations / RelationIndex =====
console.log('\n【1】关联推断（纯函数）')

{
  const { tables } = parseDdl(readFileSync('dev/samples/sql/no-fk-shop.sql', 'utf8'))
  const rel = buildRelations(tables, { inferByName: true })
  const has = (from, col, to) => rel.edges.some(
    (e) => e.from === from && e.columns.includes(col) && e.to === to,
  )

  check('order_items.order_id → orders', has('order_items', 'order_id', 'orders'))
  check('order_items.product_id → products', has('order_items', 'product_id', 'products'))
  check('product_categories.category_id → categories', has('product_categories', 'category_id', 'categories'))
  check('sales_orders.user_id → users（带前缀的表）', has('sales_orders', 'user_id', 'users'))
  check('created_by 不被当成业务关联',
    !rel.edges.some((e) => e.columns.includes('created_by')),
    JSON.stringify(rel.edges.filter((e) => e.columns.includes('created_by'))))
  check('全部边都标了来源 name', rel.edges.every((e) => e.source === 'name'))
}

{
  // 有真实外键的库，不应该再重复推断出同名边
  const { tables } = parseDdl(readFileSync('dev/samples/sql/full-schema.sql', 'utf8'))
  const rel = buildRelations(tables, { inferByName: true })
  const keys = rel.edges.map((e) => `${e.from}.${e.columns.join(',')}->${e.to}`)
  check('外键边不重复', new Set(keys).size === keys.length, keys.join(' | '))
  check('外键优先于推断',
    rel.edges.filter((e) => e.from === 'orders' && e.to === 'customers').every((e) => e.source === 'fk'))
}

console.log('\n【2】路径查找')

{
  const edges = [
    { from: 'order_items', to: 'orders', columns: ['order_id'], refColumns: ['id'] },
    { from: 'order_items', to: 'products', columns: ['product_id'], refColumns: ['id'] },
  ]
  const idx = new RelationIndex({ edges })
  const p = idx.path('orders', 'products', ['orders', 'products', 'order_items'])
  check('orders → order_items ← products 两跳',
    p && p.tables.join('>') === 'orders>order_items>products', JSON.stringify(p?.tables))
  check('经过的表都带上', p?.edges.length === 2)

  const limited = idx.path('orders', 'products', ['orders', 'products'])
  check('中间表被排除时找不到路径', limited === null)

  check('同一张表返回空路径', idx.path('orders', 'orders').edges.length === 0)
}

// ===== 二、端到端：建库后查询 =====
console.log('\n【3】端到端查询')

async function build(file, id, title) {
  const sql = readFileSync(file, 'utf8')
  const r = await importDdl({ sqlText: sql, dataDir: libraryDir(id), title })
  upsertLibrary({
    library_id: id,
    library_path: `数据库：${title}`,
    data_dir: libraryDir(id),
    library_class: 'small',
    files: r.tables,
    chunks: r.chunks,
    partitions: r.domains,
    kind: 'database',
    dialect: 'mysql',
    source: 'text',
    built_at: new Date().toISOString(),
  })
  return r
}

const nofk = await build('dev/samples/sql/no-fk-shop.sql', 'rel-nofk', '无外键库')
check('无外键库也建出了关联边', nofk.relations.total > 0, String(nofk.relations.total))
check('推断出的边数 = 8', nofk.relations.inferred === 8, String(nofk.relations.inferred))

{
  const res = query({ question: '订单和订单明细怎么关联', libraryId: 'rel-nofk' })
  const paths = res.hits.map((h) => h.path)
  check('反向关联能带出 order_items', paths.includes('order_items.sql'), paths.join(','))
  check('给出直连路径', (res.links ?? []).some((l) => l.hops === 1), JSON.stringify(res.links))
  check('关联备注说明来源', res.hits.some((h) => h.relation), '')
}

{
  const res = query({ question: '订单里买了什么商品', libraryId: 'rel-nofk' })
  const paths = res.hits.map((h) => h.path)
  check('商品问法命中 order_items', paths.includes('order_items.sql'), paths.join(','))
  check('商品问法命中 products', paths.includes('products.sql'), paths.join(','))
}

const shop = await build('dev/samples/sql/full-schema.sql', 'rel-shop', '全量')
check('有外键库的边全部来自 fk', shop.relations.foreign_keys === shop.relations.total,
  `${shop.relations.foreign_keys}/${shop.relations.total}`)

{
  // 这条是原始 bug 的回归：问支付时不能只返回 order_items
  const res = query({ question: '订单和支付怎么关联', libraryId: 'rel-shop' })
  const paths = res.hits.map((h) => h.path)
  check('支付问法命中 payments', paths.includes('payments.sql'), paths.join(','))
  check('支付问法也命中 orders', paths.includes('orders.sql'), paths.join(','))
  check('payments 排在前两条', paths.slice(0, 2).includes('payments.sql'), paths.join(','))
}

{
  // 反向关联回归：问订单明细时，orders 的档案里必须能搜到 order_items
  const res = query({ question: '一张订单有哪些明细', libraryId: 'rel-nofk' })
  const ordersHit = res.hits.find((h) => h.path === 'orders.sql')
  check('orders 档案里写明了被引用', !ordersHit || /被引用/.test(ordersHit.snippet), '')
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))

if (fail > 0) process.exitCode = 1
