// 表内容抽样的安全边界测试。
//
// 这个功能是唯一会读数据行的入口，所以测试重点不是"能不能读到数据"，
// 而是"读不到的时候会不会乱来"：
//   1. 非法表名必须在拼 SQL 之前拦住（这是唯一的注入面）
//   2. 没有客户端时必须明确报错，不能静默返回空结果假装成功
//   3. 抽样不写任何文件，不进索引
//
// 用法：node scripts/test-sample.mjs
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { detectClients, sampleTableRows, SAMPLE_ROWS_MAX } from '../../lib/dbconnect.js'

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

const conn = { user: 'root', database: 'shop' }
const isInjectionError = (msg) => /非法字符|缺少表名/.test(msg ?? '')

console.log('\n【1】注入面：非法表名必须在拼 SQL 前拦住')

const evilNames = [
  'orders; DROP TABLE users',
  'orders WHERE 1=1',
  'users--',
  '`orders`',
  '"orders"',
  'orders)',
  'orders\nSELECT 1',
  '../etc/passwd',
  '',
]

for (const name of evilNames) {
  const { errors } = await sampleTableRows('mysql', conn, [name])
  check(`拦住 ${JSON.stringify(name)}`, isInjectionError(errors[name]), errors[name])
}

console.log('\n【2】合法表名不能被误拦')

for (const name of ['orders', 'order_items', 'sales.orders', 'public.users']) {
  const { errors } = await sampleTableRows('mysql', conn, [name])
  check(`${name} 通过校验`, !isInjectionError(errors[name]), errors[name])
}

console.log('\n【3】没有客户端时必须明确报错')

const clients = detectClients()
{
  const { errors } = await sampleTableRows('mysql', conn, ['orders'])
  const msg = errors.orders ?? ''
  if (clients.mysqlClient) {
    // 本机有客户端时，这条会因为连不上库而失败——同样必须是明确的错误，不能静默成功
    check('装了客户端但连不上时，明确给出原因', msg.length > 0, msg || '（没有返回任何原因）')
  } else {
    check('没装 mysql 客户端时明确报错', /没有找到 mysql/.test(msg), msg)
  }
}

console.log('\n【4】上限与不落盘')

check('每表行数上限不超过 10', SAMPLE_ROWS_MAX <= 10, String(SAMPLE_ROWS_MAX))

{
  const text = readFileSync(join('lib', 'dbconnect.js'), 'utf8')
  check('dbconnect 不写任何文件', !/writeFileSync|appendFileSync|createWriteStream/.test(text))
  check('dbconnect 不依赖索引层', !/from '\.\/store\.js'/.test(text))
  check('lib 目录可读', readdirSync('lib').some((f) => f === 'dbconnect.js'))
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))
if (fail > 0) process.exitCode = 1
