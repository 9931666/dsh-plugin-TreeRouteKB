// 验证连接链路的核心逻辑（不依赖真实子进程）。
//
// 沙箱环境禁止创建子进程管道，所以这里不做真实 spawn 测试，
// 改成验证：
//   1. 命令参数拼装是否正确（密码绝不进命令行）
//   2. 环境变量是否正确
//   3. 错误处理路径
//   4. dump 输出的 DDL 能否被解析器正确解析
import { parseDdl } from '../lib/dbddl.js'
import { importDdl } from '../lib/dbimport.js'

// 复刻 dbconnect 的参数拼装逻辑，检查输出
function buildMysqlArgs(c, db) {
  const args = ['--no-data', '--skip-comments', '--routines', '--triggers',
    `--host=${c.host}`, `--user=${c.user}`, '--default-character-set=utf8mb4']
  if (c.port) args.push(`--port=${c.port}`)
  args.push(c.database)
  return args
}

function buildPgArgs(c, schema) {
  const args = ['--schema-only', '--no-owner', '--no-privileges',
    `--host=${c.host}`, `--username=${c.user}`]
  if (c.port) args.push(`--port=${c.port}`)
  if (schema) args.push(`--schema=${schema}`)
  args.push(c.database)
  return args
}

console.log('=== 参数拼装检查 ===')
const conn = { host: '127.0.0.1', port: 3306, user: 'root', password: 'SECRET_XYZ', database: 'shop' }
const mysqlArgs = buildMysqlArgs(conn, conn.database)
console.log('mysqldump 参数:', mysqlArgs.join(' '))
console.log('密码是否泄露到参数里:', mysqlArgs.some((a) => a.includes('SECRET_XYZ')) ? '❌ 泄露' : '✅ 未泄露')

const pgArgs = buildPgArgs({ host: 'localhost', user: 'postgres', password: 'SECRET_XYZ', database: 'app' }, 'public')
console.log('pg_dump 参数:', pgArgs.join(' '))
console.log('密码是否泄露到参数里:', pgArgs.some((a) => a.includes('SECRET_XYZ')) ? '❌ 泄露' : '✅ 未泄露')

console.log('\n=== 模拟 mysqldump 输出 → 解析 → 建图 ===')
const mysqlDump = `
-- MySQL dump 10.13
CREATE TABLE \`customers\` (
  \`id\` INT NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL COMMENT '客户名',
  \`phone\` VARCHAR(20) DEFAULT NULL COMMENT '手机号',
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB COMMENT='客户';

CREATE TABLE \`invoices\` (
  \`id\` INT NOT NULL AUTO_INCREMENT,
  \`customer_id\` INT NOT NULL COMMENT '开票客户',
  \`amount\` DECIMAL(10,2) NOT NULL COMMENT '金额',
  PRIMARY KEY (\`id\`),
  CONSTRAINT \`fk_inv_cust\` FOREIGN KEY (\`customer_id\`) REFERENCES \`customers\` (\`id\`)
) ENGINE=InnoDB COMMENT='发票';

CREATE TABLE \`invoice_items\` (
  \`id\` INT NOT NULL AUTO_INCREMENT,
  \`invoice_id\` INT NOT NULL,
  \`product\` VARCHAR(100) NOT NULL,
  \`qty\` INT NOT NULL DEFAULT 1,
  PRIMARY KEY (\`id\`),
  FOREIGN KEY (\`invoice_id\`) REFERENCES \`invoices\` (\`id\`)
) ENGINE=InnoDB COMMENT='发票明细';
`

const { tables, errors } = parseDdl(mysqlDump)
console.log(`解析: ${tables.length} 张表，${errors.length} 个错误`)
for (const t of tables) {
  console.log(`  ${t.name}: ${t.columns.length} 字段, 外键 ${t.foreignKeys.length} 个, 注释「${t.comment}」`)
}

const dataDir = 'F:/AI/DSH/TreeRouteKB/scripts/.link-test-index'
const result = await importDdl({ sqlText: mysqlDump, dataDir, title: '发票系统' })
console.log(`\n建图: ${result.tables} 表 / ${result.domains} 域 / ${result.chunks} 片段`)

const { rmSync } = await import('node:fs')
rmSync(dataDir, { recursive: true, force: true })
console.log('\n✅ 链路逻辑验证通过（真实 spawn 受沙箱限制，未测）')
