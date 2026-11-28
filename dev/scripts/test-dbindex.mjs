// 索引与慢查询线索的回归测试。
//
// 重点在「最左前缀」：写错会给出错误的"已覆盖"，
// 让用户以为有索引保护，实际上是全表扫描。
//
// 用法：node scripts/test-dbindex.mjs
import { readFileSync } from 'node:fs'

import { parseDdl } from '../../lib/dbddl.js'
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

function analyse(sql, dialect = 'mysql') {
  const { tables } = parseDdl(sql)
  const rel = buildRelations(tables, { inferByName: true })
  return analyzeIndexes(tables, rel.edges, { dialect })
}

console.log('\n【1】外键列缺索引')

{
  const a = analyse(`
    CREATE TABLE parent (id INT NOT NULL, PRIMARY KEY (id));
    CREATE TABLE child (
      id INT NOT NULL,
      parent_id INT NOT NULL,
      PRIMARY KEY (id),
      CONSTRAINT fk FOREIGN KEY (parent_id) REFERENCES parent (id)
    );
  `)
  const hit = a.findings.find((f) => f.kind === 'missing_fk_index')
  check('无索引的外键列报出来', Boolean(hit))
  check('严重程度是 high', hit?.severity === 'high')
  check('建议语句正确', hit?.suggestion === 'CREATE INDEX idx_child_parent_id ON child(parent_id);', hit?.suggestion)
}

{
  const a = analyse(`
    CREATE TABLE parent (id INT NOT NULL, PRIMARY KEY (id));
    CREATE TABLE child (
      id INT NOT NULL,
      parent_id INT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_parent (parent_id),
      CONSTRAINT fk FOREIGN KEY (parent_id) REFERENCES parent (id)
    );
  `)
  check('已有索引的外键列不误报', !a.findings.some((f) => f.kind === 'missing_fk_index'))
}

console.log('\n【2】最左前缀规则')

{
  // 复合索引 (a, b) 能服务 a 与 (a,b)，不能服务单独的 b
  const base = `
    CREATE TABLE parent (id INT NOT NULL, PRIMARY KEY (id));
    CREATE TABLE child (
      id INT NOT NULL,
      a INT NOT NULL,
      b INT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_ab (a, b),
      FOREIGN KEY (a) REFERENCES parent (id)
    );
  `
  const a = analyse(base)
  check('复合索引的第一个列算已覆盖', !a.findings.some((f) => f.kind === 'missing_fk_index' && f.columns.includes('a')))
}

{
  const sql = `
    CREATE TABLE parent (id INT NOT NULL, PRIMARY KEY (id));
    CREATE TABLE child (
      id INT NOT NULL,
      a INT NOT NULL,
      b INT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_ab (a, b),
      FOREIGN KEY (b) REFERENCES parent (id)
    );
  `
  const a = analyse(sql)
  const hit = a.findings.find((f) => f.kind === 'missing_fk_index' && f.columns.includes('b'))
  check('复合索引的第二个列不算覆盖（不能靠左前缀）', Boolean(hit))
}

{
  // 外键列本身是主键，主键就是索引
  const sql = `
    CREATE TABLE parent (id INT NOT NULL, PRIMARY KEY (id));
    CREATE TABLE child (
      parent_id INT NOT NULL,
      extra INT,
      PRIMARY KEY (parent_id),
      FOREIGN KEY (parent_id) REFERENCES parent (id)
    );
  `
  const a = analyse(sql)
  check('外键列是主键时不报缺索引', !a.findings.some((f) => f.kind === 'missing_fk_index'))
}

console.log('\n【3】冗余与低区分度索引')

{
  const a = analyse(`
    CREATE TABLE users (
      id INT NOT NULL,
      email VARCHAR(255) NOT NULL,
      status TINYINT NOT NULL DEFAULT 0,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      PRIMARY KEY (id),
      UNIQUE KEY uk_email (email),
      KEY idx_email (email),
      KEY idx_status (status),
      KEY idx_active (is_active)
    );
  `)
  check('与唯一约束重复的索引被识别', a.findings.some((f) => f.kind === 'redundant_index' && f.columns.includes('email')))
  check('TINYINT 状态列被标为低区分度', a.findings.some((f) => f.kind === 'low_selectivity_index' && f.columns.includes('status')))
  check('is_ 前缀的布尔列被标为低区分度', a.findings.some((f) => f.kind === 'low_selectivity_index' && f.columns.includes('is_active')))
  check('低区分度是 low 级，不吓人', a.findings.filter((f) => f.kind === 'low_selectivity_index').every((f) => f.severity === 'low'))
}

{
  // 复合索引里带低区分度列是正常用法，不能报
  const a = analyse(`
    CREATE TABLE orders (
      id INT NOT NULL,
      user_id INT NOT NULL,
      status TINYINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_user_status (user_id, status)
    );
  `)
  check('复合索引里的低区分度列不报', !a.findings.some((f) => f.kind === 'low_selectivity_index'))
}

{
  const a = analyse(`
    CREATE TABLE orphan (
      a INT NOT NULL,
      b INT NOT NULL
    );
  `)
  check('没有主键和索引的表被识别', a.findings.some((f) => f.kind === 'no_index'))
}

console.log('\n【4】真实样例')

{
  const { tables } = parseDdl(readFileSync('dev/samples/sql/full-schema.sql', 'utf8'))
  const rel = buildRelations(tables, { inferByName: true })
  const a = analyzeIndexes(tables, rel.edges, { dialect: 'mysql' })
  check('full-schema：只报 payments.order_id', a.findings.length === 1
    && a.findings[0].table === 'payments'
    && a.findings[0].columns.includes('order_id'), JSON.stringify(a.findings.map((f) => f.table)))
  check('full-schema：orders.customer_id 有索引不误报',
    !a.findings.some((f) => f.table === 'orders'))
}

{
  const { tables } = parseDdl(readFileSync('dev/samples/sql/mysql-shop.sql', 'utf8'))
  const rel = buildRelations(tables, { inferByName: true })
  const a = analyzeIndexes(tables, rel.edges, { dialect: 'mysql' })
  check('mysql-shop：orders.user_id 有索引不误报',
    !a.findings.some((f) => f.table === 'orders'))
  check('mysql-shop：refunds.order_id 缺索引被报',
    a.findings.some((f) => f.table === 'refunds'))
}

{
  // 无外键库：推断出来的关联同样参与索引检查
  const { tables } = parseDdl(readFileSync('dev/samples/sql/no-fk-shop.sql', 'utf8'))
  const rel = buildRelations(tables, { inferByName: true })
  const a = analyzeIndexes(tables, rel.edges, { dialect: 'mysql' })
  check('无外键库也能报出缺索引的关联列', a.findings.some((f) => f.table === 'order_items'))
  check('推断出来的关联会标明来源',
    a.findings.filter((f) => f.kind === 'missing_fk_index').every((f) => f.detail.includes('推断')),
    JSON.stringify(a.findings.find((f) => f.kind === 'missing_fk_index')?.detail))
}

console.log('\n【5】方言差异')

{
  const sql = `
    CREATE TABLE users (
      id INT NOT NULL,
      email VARCHAR(255) NOT NULL,
      PRIMARY KEY (id),
      CONSTRAINT uk_email UNIQUE (email),
      KEY idx_email (email)
    );
  `
  const my = analyse(sql, 'mysql').findings.find((f) => f.kind === 'redundant_index')
  const pg = analyse(sql, 'postgres').findings.find((f) => f.kind === 'redundant_index')
  check('MySQL 的 DROP INDEX 带 ON table', /ON users/.test(my?.suggestion ?? ''), my?.suggestion)
  check('PostgreSQL 的 DROP INDEX 不带 ON', !/ON users/.test(pg?.suggestion ?? ''), pg?.suggestion)
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))
if (fail > 0) process.exitCode = 1
