// SQLite 支持测试。
//
// 做法：用内置的 node:sqlite 建一个真实的库，再从 sqlite_master 取回原始 DDL
//（等价于 sqlite3 的 .schema 输出），然后喂给解析器。
// 这样测的是"用户真实导出来的东西"，而不是我手写的美好样例。
//
// 用法：node scripts/test-sqlite.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describeTable, parseDdl } from '../../lib/dbddl.js'
import { buildRelations } from '../../lib/relation.js'
import { analyzeIndexes } from '../../lib/dbindex.js'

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

// ---- 造一个真实的 SQLite 库，导出它的原始 DDL ----
const dir = mkdtempSync(join(tmpdir(), 'trkb-sqlite-'))
const dbPath = join(dir, 'shop.db')
const db = new DatabaseSync(dbPath)
db.exec(`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    nickname TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0
  );
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending'
  );
  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    qty INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX idx_order_items_order ON order_items(order_id);
`)
const raw = db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY tbl_name, type").all()
db.close()
rmSync(dir, { recursive: true, force: true })

const ddl = raw.map((r) => `${r.sql};`).join('\n\n')

console.log('\n【1】真实 .schema 输出能解析')
const { tables, errors } = parseDdl(ddl)
const byName = new Map(tables.map((t) => [t.name, t]))

check('解析出 4 张用户表', tables.length === 4, tables.map((t) => t.name).join(','))
check('没有解析错误', errors.length === 0, errors.join('; '))
check('sqlite_sequence 被过滤掉', !byName.has('sqlite_sequence'))

console.log('\n【2】SQLite 特有的写法')

check('AUTOINCREMENT 识别为自增', byName.get('users')?.columns.find((c) => c.name === 'id')?.autoIncrement === true)
check('列级 UNIQUE 进入 uniques', byName.get('users')?.uniques.some((u) => u.columns[0] === 'email'))
check('列级 UNIQUE 标记在字段上', byName.get('users')?.columns.find((c) => c.name === 'email')?.unique === true)
check('括号默认值 (datetime(\'now\')) 取全',
  /datetime\('now'\)/.test(byName.get('users')?.columns.find((c) => c.name === 'created_at')?.default ?? ''),
  byName.get('users')?.columns.find((c) => c.name === 'created_at')?.default)
check('字符串默认值保留引号',
  byName.get('orders')?.columns.find((c) => c.name === 'status')?.default === "'pending'",
  byName.get('orders')?.columns.find((c) => c.name === 'status')?.default)

console.log('\n【3】独立的 CREATE INDEX')

check('被识别进对应表的 indexes',
  byName.get('order_items')?.indexes.some((i) => i.name === 'idx_order_items_order'))
check('索引列名正确',
  byName.get('order_items')?.indexes.find((i) => i.name === 'idx_order_items_order')?.columns.join(',') === 'order_id')

console.log('\n【4】列级 REFERENCES')

{
  const rel = buildRelations(tables, { inferByName: true })
  check('orders.user_id → users', rel.edges.some((e) => e.from === 'orders' && e.to === 'users'))
  check('order_items.product_id → products',
    rel.edges.some((e) => e.from === 'order_items' && e.to === 'products'))
  check('列级 REFERENCES 标为真实外键', rel.edges.every((e) => e.source === 'fk'))
}

console.log('\n【5】渲染与索引分析')

{
  const text = describeTable(byName.get('users'))
  check('渲染里标出了唯一', /· 唯一/.test(text), text.split('\n').slice(0, 6).join(' / '))
}

{
  const rel = buildRelations(tables, { inferByName: true })
  const a = analyzeIndexes(tables, rel.edges, { dialect: 'sqlite' })
  check('已建索引的 order_items.order_id 不误报',
    !a.findings.some((f) => f.table === 'order_items' && f.columns.includes('order_id')))
  check('缺索引的 order_items.product_id 被报',
    a.findings.some((f) => f.table === 'order_items' && f.columns.includes('product_id')))
  check('唯一约束的 email 不算缺索引',
    !a.findings.some((f) => f.table === 'users' && f.columns.includes('email')))
}

console.log('\n【6】表内联写法的 SQLite DDL')

{
  const inline = `
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );
    CREATE TABLE product_categories (
      product_id INTEGER NOT NULL REFERENCES products(id),
      category_id INTEGER NOT NULL REFERENCES categories(id),
      PRIMARY KEY (product_id, category_id)
    );
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      category_id INTEGER
    );
  `
  const r = parseDdl(inline)
  const pc = r.tables.find((t) => t.name === 'product_categories')
  check('复合主键正确', pc?.primaryKey.join(',') === 'product_id,category_id', pc?.primaryKey.join(','))
  check('表内 FOREIGN KEY 正确', pc?.foreignKeys.length === 2, String(pc?.foreignKeys.length))
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))
if (fail > 0) process.exitCode = 1
