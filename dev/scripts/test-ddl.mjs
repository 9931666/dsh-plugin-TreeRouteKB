// 验证 DDL 解析器对 MySQL / PostgreSQL 两种方言的解析能力。
import { readFileSync } from 'node:fs'

import { describeTable, inferDomain, parseDdl } from '../../lib/dbddl.js'

for (const file of ['dev/samples/sql/mysql-shop.sql', 'dev/samples/sql/postgres-cms.sql']) {
  console.log('='.repeat(70))
  console.log(`文件：${file}`)
  console.log('='.repeat(70))

  const sql = readFileSync(file, 'utf8')
  const { tables, errors } = parseDdl(sql)

  console.log(`解析出 ${tables.length} 张表，错误 ${errors.length} 个`)
  if (errors.length) errors.forEach((e) => console.log(`  ! ${e}`))

  for (const t of tables) {
    console.log(`\n--- ${t.name} ---`)
    console.log(`  注释: ${t.comment || '(无)'}`)
    console.log(`  字段: ${t.columns.length} 个`)
    console.log(`  主键: ${t.primaryKey.join(', ') || '(无)'}`)
    if (t.foreignKeys.length) {
      for (const fk of t.foreignKeys) {
        console.log(`  外键: ${fk.columns.join(',')} → ${fk.refTable}(${fk.refColumns.join(',')})`)
      }
    }
    console.log(`  推断业务域: ${inferDomain(t)}`)
  }

  console.log('\n【渲染文本示例 — 第一张表】')
  console.log(describeTable(tables[0]))
  console.log()
}
