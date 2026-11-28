// 中英术语桥接测试。
//
// 这条规则守的是一个很隐蔽的坑：
// 标签（capability / triggerHint）只参与"选哪个分区"，
// 真正的召回靠索引文本。如果中文说法只写进标签、没写进文本，
// 结果是「路由选对了分区，进到叶子里一条都搜不到，返回空结果」。
//
// 用法：node scripts/test-terms.mjs
process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-termtest'

import { rmSync } from 'node:fs'
import { join } from 'node:path'

import { libraryDir } from '../../lib/config.js'
import { importDdl } from '../../lib/dbimport.js'
import { openStore } from '../../lib/store.js'
import { zhAliasesOf, zhAliasesOfTable } from '../../lib/terms.js'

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

console.log('\n【1】词表本身')

const cases = [
  ['orders', '订单'],
  ['order_items', '明细'],
  ['customers', '客户'],
  ['products', '商品'],
  ['product_id', '商品'],
  ['carts', '购物车'],
  ['v_daily_sales', '销售'],
  ['payments', '支付'],
  ['refunds', '退款'],
]
for (const [id, expect] of cases) {
  check(`${id} → 含「${expect}」`, zhAliasesOf(id).includes(expect), JSON.stringify(zhAliasesOf(id)))
}

check('v_daily_sales 同时带出「每天」', zhAliasesOf('v_daily_sales').includes('每天'))
check('user_roles 同时带出「用户」「角色」',
  zhAliasesOf('user_roles').includes('用户') && zhAliasesOf('user_roles').includes('角色'))

console.log('\n【2】边界：不能把无关词误伤')

check('t_01 这种无语义名字不会乱猜', zhAliasesOf('t_01').length === 0, JSON.stringify(zhAliasesOf('t_01')))
check('orders 不会带出「客户」', !zhAliasesOf('orders').includes('客户'))

console.log('\n【3】中文说法必须进索引文本（这是关键的回归点）')

const sql = `
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  level INTEGER DEFAULT 1
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  total REAL,
  status TEXT DEFAULT 'pending'
);
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL,
  qty INTEGER
);
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  price REAL
);
`

const built = await importDdl({
  sqlText: sql,
  dataDir: libraryDir('term-e2e'),
  title: '桥接验证',
  dialect: 'sqlite',
})

const store = openStore(join(built.data_dir, 'index.db'))
try {
  const hitsFor = (q) => store.search(q, { limit: 5 }).rows.map((r) => r.rel_path)

  // 这些查询在字面上一处都对不上英文表名，只能靠中文说法命中
  check('「客户下了哪些订单」能召回 orders', hitsFor('客户下了哪些订单').includes('orders.sql'),
    hitsFor('客户下了哪些订单').join(','))
  check('「订单里买了什么商品」能召回 order_items', hitsFor('订单里买了什么商品').includes('order_items.sql'),
    hitsFor('订单里买了什么商品').join(','))
  check('「商品价格」能召回 products', hitsFor('商品价格').includes('products.sql'),
    hitsFor('商品价格').join(','))
  check('「订单状态」能召回 orders', hitsFor('订单状态').includes('orders.sql'),
    hitsFor('订单状态').join(','))

  // 索引文本里应当真的有「中文说法」这一行
  {
    const { DatabaseSync } = await import('node:sqlite')
    const raw = new DatabaseSync(join(built.data_dir, 'index.db'), { readOnly: true })
    try {
      const row = raw.prepare("SELECT text FROM chunks WHERE file_id IN (SELECT id FROM files WHERE rel_path = 'orders.sql')").get()
      check('orders 的索引文本含「中文说法」', /中文说法：/.test(row?.text ?? ''), String(row?.text).slice(0, 60))
      const col = raw.prepare("SELECT text FROM chunks WHERE file_id IN (SELECT id FROM files WHERE rel_path = 'customers.sql')").get()
      check('customers 的索引文本含「被引用」', /被引用：/.test(col?.text ?? ''), String(col?.text).slice(0, 60))
    } finally {
      raw.close()
    }
  }
} finally {
  store.close()
}

console.log('\n【4】视图同样要带中文说法')

{
  const vsql = `
    CREATE TABLE orders (id INTEGER PRIMARY KEY, created_at TEXT, total REAL);
    CREATE VIEW v_daily_sales AS
      SELECT date(created_at) AS day, SUM(total) AS revenue FROM orders GROUP BY 1;
  `
  const v = await importDdl({ sqlText: vsql, dataDir: libraryDir('term-view'), title: '视图桥接', dialect: 'sqlite' })
  const vs = openStore(join(v.data_dir, 'index.db'))
  try {
    for (const q of ['每天销售额', '每日营收', '按天统计']) {
      const rows = vs.search(q, { limit: 5 }).rows.map((r) => r.rel_path)
      check(`视图 ${q} → view_v_daily_sales.sql`, rows.includes('view_v_daily_sales.sql'), rows.join(','))
    }
  } finally {
    vs.close()
  }
}

console.log('\n【5】字段名也能推出语义')

{
  // 没有任何注释、表名也没有意义，只能靠字段名认
  const t = {
    name: 't_1001',
    columns: [
      { name: 'id' }, { name: 'order_no' }, { name: 'amount' },
      { name: 'pay_time' }, { name: 'created_at' },
    ],
  }
  const aliases = zhAliasesOfTable(t)
  check('字段名推得出「金额」', aliases.includes('金额'), JSON.stringify(aliases))
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))
if (fail > 0) process.exitCode = 1
