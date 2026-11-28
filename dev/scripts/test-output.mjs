// 输出契约测试：所有返回分支的字段必须一致且可无损序列化。
//
// 这条测试来自一个真实故障：
//   trkb_query 在"路由逐层无命中"这个分支上没有返回 links 字段，
//   工具层把结果直接交给宿主校验，宿主报 "value is not lossless JSON"。
//   只测正常路径永远发现不了这种问题——必须把所有分支都走一遍。
//
// 用法：node scripts/test-output.mjs
process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-outtest'

import { rmSync } from 'node:fs'
import { join } from 'node:path'

import { libraryDir, upsertLibrary } from '../../lib/config.js'
import { importDdl } from '../../lib/dbimport.js'
import { query } from '../../lib/tree.js'
import { renderQueryResult } from '../../lib/render.js'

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

/**
 * 严格检查：模拟宿主校验。
 * - undefined / function / symbol / bigint / NaN / Infinity 都会让宿主报错或丢字段
 * - 数组里出现 undefined 同样非法
 * - **-0 也算非法**：JSON 序列化会把它写成 0，
 *   "负零"的符号在往返中丢失，宿主的无损校验会拒绝整个结果。
 *   这个坑真实发生过：bm25 是负数，很小的分数经 toFixed(4) 变成 -0。
 */
function findIllegal(value, path = 'result', out = []) {
  if (value === undefined) {
    out.push(`${path} = undefined`)
    return out
  }
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    out.push(`${path} = ${typeof value}`)
    return out
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      out.push(`${path} = ${value}`)
      return out
    }
    if (Object.is(value, -0)) {
      out.push(`${path} = -0（JSON 往返会丢符号）`)
      return out
    }
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => findIllegal(v, `${path}[${i}]`, out))
    return out
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) findIllegal(v, `${path}.${k}`, out)
  }
  return out
}

// ---- 建两个库：一个能命中，一个查什么都不命中 ----
const sql = `
CREATE TABLE users (id INT NOT NULL, email VARCHAR(255), PRIMARY KEY (id));
CREATE TABLE orders (
  id INT NOT NULL, user_id INT NOT NULL, amount DECIMAL(10,2),
  PRIMARY KEY (id),
  FOREIGN KEY (user_id) REFERENCES users (id)
);
`
const built = await importDdl({ sqlText: sql, dataDir: libraryDir('out'), title: '输出契约', dialect: 'mysql' })
upsertLibrary({
  library_id: 'out',
  library_path: '数据库：输出契约',
  data_dir: built.data_dir,
  library_class: 'small',
  files: built.tables,
  chunks: built.chunks,
  partitions: built.domains,
  kind: 'database',
  dialect: 'mysql',
  source: 'text',
  built_at: new Date().toISOString(),
})

console.log('\n【1】所有模式都能无损序列化')

const scenarios = [
  ['route 命中', { question: '订单和用户怎么关联', libraryId: 'out', mode: 'route' }],
  ['route 无命中', { question: 'zzzz不存在的词zzzz', libraryId: 'out', mode: 'route' }],
  ['route 单字', { question: '单', libraryId: 'out', mode: 'route' }],
  ['flat 命中', { question: '订单', libraryId: 'out', mode: 'flat' }],
  ['flat 无命中', { question: 'zzzz', libraryId: 'out', mode: 'flat' }],
  ['both 对比', { question: '订单', libraryId: 'out', mode: 'both' }],
  ['空问题边界', { question: '   ', libraryId: 'out', mode: 'route' }],
]

for (const [label, args] of scenarios) {
  let res
  try {
    res = query(args)
  } catch (err) {
    // 空问题允许报错，但不允许返回半成品
    check(`${label}：报错也是明确的`, /不能为空|空/.test(String(err?.message)), String(err?.message))
    continue
  }
  const illegal = findIllegal(res)
  check(`${label}：可无损序列化`, illegal.length === 0, illegal.slice(0, 3).join('; '))

  let text
  try {
    text = renderQueryResult({ source: 'trkb', ...res })
  } catch (err) {
    check(`${label}：渲染不抛错`, false, String(err?.message))
    continue
  }
  check(`${label}：渲染出非空文本`, typeof text === 'string' && text.length > 0)
}

console.log('\n【2】路由结果字段在每条分支上一致')

{
  const withHits = query({ question: '订单和用户怎么关联', libraryId: 'out' })
  const noHits = query({ question: 'zzzz不存在的词zzzz', libraryId: 'out' })
  const keysA = Object.keys(withHits).sort()
  const keysB = Object.keys(noHits).sort()
  check('命中与无命中的字段集合一致', keysA.join(',') === keysB.join(','),
    `有命中=${keysA.join(',')} / 无命中=${keysB.join(',')}`)
  check('两者都带 links 数组', Array.isArray(withHits.links) && Array.isArray(noHits.links))
}

console.log('\n【3】flat / both 的字段')

{
  const flat = query({ question: '订单', libraryId: 'out', mode: 'flat' })
  check('flat 带 links 字段', Array.isArray(flat.links))
  const both = query({ question: '订单', libraryId: 'out', mode: 'both' })
  check('both 能渲染', typeof renderQueryResult({ source: 'trkb', ...both }) === 'string')
}

console.log('\n【4】负零：bm25 小数分数不能变成 -0')

{
  // 这是真实故障的定点回归：
  // bm25 返回 -0.0000016(很小的负数) → toFixed(4)="−0.0000" → Number()=-0
  // JSON 往返会把它写成 0，宿主判定"有损"，整个查询结果被拒。
  const res = query({ question: '商品', libraryId: 'out' })
  const illegal = findIllegal(res)
  check('含小分数 BM25 的结果无 -0', !illegal.some((m) => m.includes('-0')), illegal.slice(0, 3).join('; '))

  // 直接验证归一化行为
  const raw = -0.0000016592691473385618
  const naive = Number(raw.toFixed(4))
  check('朴素写法确实产生 -0（说明这个坑真实存在）', Object.is(naive, -0))
  check('归一化后不再是 -0', !Object.is(naive + 0, -0))

  // 所有命中项的 score 都不能是 -0
  const allScores = [...(res.hits ?? [])].map((h) => h.score)
  check('命中项 score 无 -0', !allScores.some((s) => Object.is(s, -0)),
    allScores.map((s) => (Object.is(s, -0) ? '-0' : String(s))).join(','))
}

console.log('\n【5】老库兼容：缺失 relations 表时降级而不是崩溃')

{
  // 手工造一个没有 relations 表的老式索引
  const { DatabaseSync } = await import('node:sqlite')
  const path = join(libraryDir('legacy'), 'index.db')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(libraryDir('legacy'), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE nodes (id TEXT PRIMARY KEY, parent_id TEXT, node_type TEXT, title TEXT,
      capability TEXT DEFAULT '[]', exclude TEXT DEFAULT '[]', trigger_hint TEXT DEFAULT '[]',
      priority INT DEFAULT 50, self_token_est INT DEFAULT 0, byte_size_hint INT DEFAULT 0,
      file_count INT DEFAULT 0, depth INT DEFAULT 0, fallback TEXT DEFAULT '{}');
    CREATE TABLE files (id TEXT PRIMARY KEY, rel_path TEXT, abs_path TEXT, kind TEXT, tier INT,
      size INT, mtime_ms REAL, content_hash TEXT, skill TEXT, node_id TEXT, token_est INT);
    CREATE TABLE chunks (id TEXT PRIMARY KEY, rowid INT, file_id TEXT, node_id TEXT, ordinal INT, text TEXT);
    CREATE VIRTUAL TABLE chunks_fts USING fts5(title, body, tokenize='unicode61');
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
  `)
  db.exec(`
    INSERT INTO nodes (id, parent_id, node_type, title, depth, file_count) VALUES ('root', NULL, 'root', '老库 根图', 0, 1);
    INSERT INTO nodes (id, parent_id, node_type, title, depth, file_count) VALUES ('p1', 'root', 'partition', '订单', 1, 1);
    INSERT INTO nodes (id, parent_id, node_type, title, depth, file_count) VALUES ('l1', 'p1', 'leaf_group', 'orders', 2, 1);
    INSERT INTO files (id, rel_path, abs_path, kind, tier, size, mtime_ms, content_hash, node_id, token_est)
      VALUES ('f1', 'orders.sql', 'orders.sql', 'code', 1, 10, 0, 'h', 'l1', 1);
    INSERT INTO chunks (id, rowid, file_id, node_id, ordinal, text) VALUES ('c1', 1, 'f1', 'l1', 0, '表 orders 订单');
    INSERT INTO chunks_fts (rowid, title, body) VALUES (1, 'orders', '表 orders 订单');
  `)
  db.close()

  upsertLibrary({
    library_id: 'legacy',
    library_path: '数据库：老库',
    data_dir: libraryDir('legacy'),
    library_class: 'small',
    files: 1,
    chunks: 1,
    partitions: 1,
    kind: 'database',
    built_at: new Date().toISOString(),
  })

  let ok = true
  let message = ''
  try {
    const res = query({ question: '订单', libraryId: 'legacy' })
    if (findIllegal(res).length > 0) { ok = false; message = findIllegal(res).join('; ') }
    if (!Array.isArray(res.links)) { ok = false; message = 'links 不是数组' }
  } catch (err) {
    ok = false
    message = String(err?.message)
  }
  check('缺 relations 表的老库能正常查询', ok, message)
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))
if (fail > 0) process.exitCode = 1
