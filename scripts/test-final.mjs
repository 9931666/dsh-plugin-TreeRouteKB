// 最终验证：模拟 Host 环境，跑通全部 5 个工具。
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/scripts/.final-test'

const pluginPath = 'F:/AI/DSH/TreeRouteKB/index.js'
const mod = await import(pathToFileURL(pluginPath).href)

const registered = new Map()
const ctx = {
  logger: { debug: () => {}, info: () => {} },
  tools: { register(def) { registered.set(def.name, def); return () => {} } },
  effect(fn) { fn(); return () => {} },
  on() { return () => {} },
  get(name) { return name === 'webServer' ? { register: () => () => {} } : undefined },
}

await mod.apply(ctx)
console.log('已注册工具:', [...registered.keys()].join(', '))

const call = async (name, args) => {
  const def = registered.get(name)
  if (!def) throw new Error(`未注册: ${name}`)
  const value = await def.execute(args, {})
  return { value, text: def.output.render(args, value)[0]?.text ?? '' }
}

console.log('\n' + '='.repeat(60))
console.log('trkb_db_check')
console.log('='.repeat(60))
console.log((await call('trkb_db_check', {})).text)

console.log('\n' + '='.repeat(60))
console.log('trkb_db_import（贴入 DDL）')
console.log('='.repeat(60))
const ddl = `
CREATE TABLE users (
  id BIGINT PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  name VARCHAR(64) COMMENT '姓名'
);
CREATE TABLE orders (
  id BIGINT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  amount DECIMAL(10,2) COMMENT '金额',
  FOREIGN KEY (user_id) REFERENCES users(id)
);
`
const imp = await call('trkb_db_import', { sql_text: ddl, title: '测试库', dialect: 'postgres' })
console.log(imp.text)

console.log('\n' + '='.repeat(60))
console.log('trkb_query 查数据库地图')
console.log('='.repeat(60))
const q = await call('trkb_query', { question: '订单和用户怎么关联', library_id: '测试库', mode: 'route' })
console.log(q.text.slice(0, 700))

console.log('\n' + '='.repeat(60))
console.log('trkb_status')
console.log('='.repeat(60))
const st = await call('trkb_status', {})
console.log(st.text.slice(0, 500))

// 清理
const { rmSync } = await import('node:fs')
rmSync('F:/AI/DSH/TreeRouteKB/scripts/.final-test', { recursive: true, force: true })
console.log('\n临时索引已清理')
