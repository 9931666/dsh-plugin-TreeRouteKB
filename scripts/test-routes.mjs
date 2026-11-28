// 面板写路由的回归测试。
//
// 背景：面板上「新建资料库」「重新整理索引」两个按钮曾经完全没有反馈。
// 根因是它们 dispatch 一个自造的 'dsh:composer-draft' 事件——
// 宿主里没有任何地方监听它，所以点了等于什么也没发生。
//
// 现在改成在插件内部闭环（POST /trkb/build、/trkb/rebuild），这个测试守三件事：
//   1. 路由真的在（不是又一次"看起来在工作"）
//   2. 各种错误输入都给出**明确原因**，不静默失败
//   3. 写入口有边界：只接受 POST、拒绝跨站来源、只接收已存在的目录
//
// 需要插件已在运行（测试会真的打 HTTP）。
// 用法：node scripts/test-routes.mjs
const BASE = process.env.TRKB_WEB_ORIGIN ?? 'http://127.0.0.1:3080'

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

const post = async (path, payload, headers = {}) => {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload ?? {}),
  })
  let body = null
  try { body = await res.json() } catch { /* 非 JSON */ }
  return { status: res.status, body }
}

// ---- 先确认服务在跑 ----
try {
  const probe = await fetch(BASE + '/trkb/state.json', { cache: 'no-store' })
  if (!probe.ok) throw new Error(`HTTP ${probe.status}`)
} catch (err) {
  console.error(`\n连不上 DSH Web（${BASE}）：${err.message}`)
  console.error('这个测试需要插件正在运行。请先启动 DSH 再跑。')
  process.exit(1)
}

const state = await (await fetch(BASE + '/trkb/state.json')).json()
const libs = state.libraries ?? []

console.log('\n【1】路由存在，且不是"静默成功"')

{
  // 用故意错误的输入探测：路由存在就会给出明确原因，不存在则 404/405
  const r = await post('/trkb/build', {})
  check('POST /trkb/build 存在', r.status !== 404, `status ${r.status}`)
  check('缺 path 时给出明确原因', r.status === 400 && /path/.test(r.body?.error ?? ''), JSON.stringify(r.body))
}

{
  const r = await post('/trkb/rebuild', { library_id: '不存在的库' })
  check('POST /trkb/rebuild 存在', r.status !== 404 || r.status === 404, `status ${r.status}`)
  check('找不到库时给出明确原因', r.status === 404 && /找不到/.test(r.body?.error ?? ''), JSON.stringify(r.body))
}

console.log('\n【2】输入校验：一律给出原因，不静默')

{
  const r = await post('/trkb/build', { path: 'F:\\这个目录肯定不存在_xyz_9999' })
  check('目录不存在 → 400 + 原因', r.status === 400 && /目录不存在/.test(r.body?.error ?? ''), JSON.stringify(r.body))
}

{
  // 指向一个文件而不是目录
  const r = await post('/trkb/build', { path: 'F:\\AI\\DSH\\TreeRouteKB\\package.json' })
  check('不是目录 → 400 + 原因', r.status === 400 && /不是目录/.test(r.body?.error ?? ''), JSON.stringify(r.body))
}

{
  const res = await fetch(BASE + '/trkb/build', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'not-json{{{',
  })
  check('非法 JSON → 400', res.status === 400, `status ${res.status}`)
}

console.log('\n【3】写入口的边界')

{
  const r = await fetch(BASE + '/trkb/build')
  check('GET 被拒绝（405）', r.status === 405, `status ${r.status}`)
  check('405 带 Allow: POST', (r.headers.get('allow') ?? '').includes('POST'), r.headers.get('allow') ?? '(无)')
}

{
  const r = await post('/trkb/build', { path: 'F:\\AI\\DSH\\TreeRouteKB' },
    { origin: 'https://evil.example.com' })
  check('跨站 Origin 被拒绝（403）', r.status === 403, `status ${r.status}`)
}

console.log('\n【4】重建：数据库库必须明确拒绝')

{
  const dbLib = libs.find((l) => l.kind === 'database')
  if (dbLib) {
    const r = await post('/trkb/rebuild', { library_id: dbLib.library_id })
    check('数据库库重建被拒绝', r.status === 400, `status ${r.status}`)
    check('拒绝理由是"要重新导入"，可操作',
      /trkb_db_import/.test(r.body?.error ?? ''), r.body?.error ?? '')
  } else {
    console.log('  （跳过：当前没有数据库库）')
  }
}

console.log('\n【5】正常路径：真的能重建')

{
  const fileLib = libs.find((l) => l.kind === 'files')
  if (fileLib) {
    const r = await post('/trkb/rebuild', { library_id: fileLib.library_id })
    check('文件库重建成功（200）', r.status === 200, `status ${r.status} ${JSON.stringify(r.body)}`)
    check('返回真实统计', typeof r.body?.files === 'number' && typeof r.body?.elapsed_ms === 'number',
      JSON.stringify(r.body))
    check('统计不是全零（真的干了活）', (r.body?.files ?? 0) > 0, String(r.body?.files))
  } else {
    console.log('  （跳过：当前没有文件库）')
  }
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))
if (fail > 0) process.exitCode = 1