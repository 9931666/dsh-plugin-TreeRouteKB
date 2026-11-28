#!/usr/bin/env node
/**
 * 假的 mysqldump / pg_dump，用于测试连接链路。
 *
 * 它的行为：
 *   - 校验环境变量里的密码（模拟认证失败）
 *   - 校验参数里的 host/user/port（模拟连接失败）
 *   - 成功时输出一段固定的 DDL
 *
 * 这样可以在没有真实数据库的机器上验证整条链路：
 * 参数拼装 → 子进程调用 → 输出解析 → 建库。
 */
const args = process.argv.slice(2)
const scriptName = process.argv[1].split(/[\\/]/).pop()

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

// 模拟：密码必须是 testpass
const expectedPassword = 'testpass'
const provided = scriptName.startsWith('pg')
  ? process.env.PGPASSWORD
  : process.env.MYSQL_PWD

if (provided !== expectedPassword) {
  fail(`Access denied for user (using password: ${provided ? 'YES' : 'NO'})`)
}

// 模拟：host 必须是 localhost / 127.0.0.1
const hostArg = args.find((a) => a.startsWith('--host='))
if (hostArg) {
  const host = hostArg.slice('--host='.length)
  if (!['localhost', '127.0.0.1'].includes(host)) {
    fail(`Can't connect to MySQL server on '${host}' (10061)`)
  }
}

// 模拟：数据库名必须存在
const db = args[args.length - 1]
if (!db || ['nonexistent', 'nodatabase'].includes(db)) {
  fail(`Unknown database '${db}'`)
}

// 输出固定的 DDL
if (scriptName.startsWith('pg')) {
  process.stdout.write(`
-- PostgreSQL database dump
CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE users IS '用户账户';
CREATE TABLE sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  token VARCHAR(128) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
COMMENT ON TABLE sessions IS '登录会话';
`)
} else {
  process.stdout.write(`
-- MySQL dump
CREATE TABLE \`customers\` (
  \`id\` INT NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL COMMENT '客户名',
  PRIMARY KEY (\`id\`)
) COMMENT='客户';
CREATE TABLE \`invoices\` (
  \`id\` INT NOT NULL AUTO_INCREMENT,
  \`customer_id\` INT NOT NULL,
  \`amount\` DECIMAL(10,2) NOT NULL COMMENT '金额',
  PRIMARY KEY (\`id\`),
  CONSTRAINT \`fk_inv_cust\` FOREIGN KEY (\`customer_id\`) REFERENCES \`customers\` (\`id\`)
) COMMENT='发票';
`)
}
