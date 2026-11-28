// 验证数据库客户端探测与参数校验。
import { detectClients, dumpSchema, findExecutable } from '../lib/dbconnect.js'

console.log('=== 本机数据库客户端探测 ===')
const clients = detectClients()
for (const [k, v] of Object.entries(clients)) {
  console.log(`  ${k.padEnd(12)}: ${v ?? '未安装'}`)
}

console.log('\n=== 已知工具探测 ===')
for (const name of ['node', 'git', 'npm']) {
  const p = findExecutable(name)
  console.log(`  ${name.padEnd(10)}: ${p ? '已找到' : '未找到'}`)
}

console.log('\n=== 参数校验（应当报错） ===')
const badCases = [
  ['缺 user', { database: 'x' }],
  ['缺 database', { user: 'root' }],
  ['非法 host', { user: 'root', database: 'x', host: 'a; rm -rf /' }],
  ['非法 port', { user: 'root', database: 'x', port: 99999 }],
  ['非法 user', { user: 'a b', database: 'x' }],
]
for (const [label, conn] of badCases) {
  try {
    await dumpSchema('mysql', conn)
    console.log(`  ${label}: 未报错（异常）`)
  } catch (e) {
    console.log(`  ${label}: ${e.message.slice(0, 60)}`)
  }
}

console.log('\n=== 未安装客户端时的提示 ===')
try {
  await dumpSchema('mysql', { user: 'root', database: 'test', password: 'secret' })
} catch (e) {
  console.log(`  ${e.message}`)
}

console.log('\n=== 不支持的类型 ===')
try {
  await dumpSchema('oracle', { user: 'root', database: 'x' })
} catch (e) {
  console.log(`  ${e.message}`)
}
