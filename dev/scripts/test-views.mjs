// MySQL 视图解析的回归测试。
//
// 这一段的历史：用户问「视图在 MySQL 里怎么呈现」，我去验的时候才发现
// **从真实 MySQL 用 mysqldump 导出的视图会一个都不剩**。
//
// 根因：mysqldump 把视图包在 `/*!50001 CREATE VIEW ... *\/` 里，
// 而那是 MySQL 的「版本条件注释」——它是**可执行 SQL**，不是注释。
// 解析器当时把它当普通块注释整段删掉了。
//
// 用法：node scripts/test-views.mjs
import { parseDdl, parseCreateViewFromDefinition, describeView } from '../../lib/dbddl.js'
import { buildRelations } from '../../lib/relation.js'
import { importDdl } from '../../lib/dbimport.js'
import { zhAliasesOf } from '../../lib/terms.js'
import { libraryDir } from '../../lib/config.js'
import { rmSync } from 'node:fs'

process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/dev/samples/sql/.trkb-viewtest'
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

// 真实 mysqldump 的视图输出（MySQL 5.7 / 8.0 都长这样）
const realDump = `
DROP TABLE IF EXISTS \`customers\`;
CREATE TABLE \`customers\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`name\` varchar(100) NOT NULL COMMENT '客户名称',
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB COMMENT='客户档案';

DROP TABLE IF EXISTS \`orders\`;
CREATE TABLE \`orders\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`customer_id\` int NOT NULL,
  \`amount\` decimal(10,2) NOT NULL,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB COMMENT='订单';

/*!50001 DROP VIEW IF EXISTS \`v_customer_orders\`*/;
SET @saved_cs_client     = @@character_set_client;
/*!50503 SET character_set_client = utf8mb4 */;
/*!50001 CREATE VIEW \`v_customer_orders\` AS SELECT
 1 AS \`customer_id\`,
 1 AS \`name\`,
 1 AS \`order_count\`,
 1 AS \`total\`*/;
SET character_set_client = @saved_cs_client;

/*!50001 DROP VIEW IF EXISTS \`v_paid_orders\`*/;
/*!50001 CREATE VIEW \`v_paid_orders\` AS SELECT
 1 AS \`id\`,
 1 AS \`amount\`*/;
SET character_set_client = @saved_cs_client;
`

console.log('\n【1】版本条件注释 /*!50001 ... */ 不能当注释删掉')

{
  const r = parseDdl(realDump)
  check('表解析正常', r.tables.length === 2, String(r.tables.length))
  check('视图不再丢失（2 个）', r.views.length === 2, `${r.views.length}: ${r.views.map((v) => v.name)}`)
  check('视图名正确',
    r.views.map((v) => v.name).sort().join(',') === 'v_customer_orders,v_paid_orders',
    r.views.map((v) => v.name).join(','))
}

console.log('\n【2】普通块注释仍然要被丢掉')

{
  const r = parseDdl(`
    /* 这是普通注释，里面提到的假表 fake_table 不该被解析 */
    CREATE TABLE real_table (id INT PRIMARY KEY);
    /*!40101 CREATE TABLE conditional_table (id INT PRIMARY KEY); */
  `)
  check('普通块注释里的内容不产生表', !r.tables.some((t) => t.name === 'fake_table'),
    r.tables.map((t) => t.name).join(','))
  check('条件注释里的内容要产生表', r.tables.some((t) => t.name === 'conditional_table'),
    r.tables.map((t) => t.name).join(','))
}

console.log('\n【3】占位定义：名字能拿到，但来源表拿不到（必须如实承认）')

{
  const r = parseDdl(realDump)
  const v = r.views.find((x) => x.name === 'v_customer_orders')
  check('占位定义下 sources 为空', Array.isArray(v?.sources) && v.sources.length === 0,
    JSON.stringify(v?.sources))
  // 但中文说法仍能从视图名推出来——名字本身就是重要信息
  check('仍能从名字推出中文说法', zhAliasesOf('v_customer_orders').includes('客户'),
    JSON.stringify(zhAliasesOf('v_customer_orders')))
}

console.log('\n【4】用真实定义补全（直连 MySQL 时走这条）')

{
  // information_schema.views.view_definition 里存的裸 SELECT
  const definition = 'select `c`.`id` AS `customer_id`,`c`.`name` AS `name`,'
    + 'count(`o`.`id`) AS `order_count`,sum(`o`.`amount`) AS `total` '
    + 'from (`customers` `c` left join `orders` `o` on((`o`.`customer_id` = `c`.`id`))) '
    + 'group by `c`.`id`,`c`.`name`'

  const rebuilt = parseCreateViewFromDefinition('v_customer_orders', definition)
  check('从裸 SELECT 取出来源表', rebuilt.sources.includes('customers') && rebuilt.sources.includes('orders'),
    JSON.stringify(rebuilt.sources))
  check('抽出聚合语义（COUNT/SUM/GROUP BY）',
    rebuilt.hints.includes('计数') || rebuilt.hints.includes('求和'),
    JSON.stringify(rebuilt.hints))
  check('识别出 LEFT JOIN', rebuilt.hints.includes('关联'), JSON.stringify(rebuilt.hints))
}

console.log('\n【5】端到端：补全后的视图能回答「每天的销售额」这类问题')

{
  const dumped = `
CREATE TABLE \`orders\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`created_at\` datetime NOT NULL,
  \`total\` decimal(12,2) NOT NULL,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB COMMENT='订单';
/*!50001 CREATE VIEW \`v_daily_sales\` AS SELECT 1 AS \`day\`, 1 AS \`revenue\`*/;
`
  const definitions = new Map([
    ['v_daily_sales', 'select cast(`orders`.`created_at` as date) AS `day`,'
      + 'sum(`orders`.`total`) AS `revenue` from `orders` group by cast(`orders`.`created_at` as date)'],
  ])

  const built = await importDdl({
    sqlText: dumped,
    dataDir: libraryDir('viewtest'),
    title: '视图补全',
    dialect: 'mysql',
    viewDefinitions: definitions,
  })

  check('建图成功', built.tables === 1 && built.views === 1, JSON.stringify({ t: built.tables, v: built.views }))

  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(`${built.data_dir}/index.db`, { readOnly: true })
  try {
    const row = db.prepare("SELECT text FROM chunks WHERE file_id IN (SELECT id FROM files WHERE rel_path LIKE 'view_%')").get()
    check('视图索引文本里写明了来源表', /来源于表：.*orders/.test(row?.text ?? ''), String(row?.text).slice(0, 120))
    check('视图索引文本里含中文说法', /中文说法：/.test(row?.text ?? ''), String(row?.text).slice(0, 120))
  } finally {
    db.close()
  }
}

console.log('\n【6】渲染：补全与未补全要能区分')

{
  const complete = {
    name: 'v_daily_sales',
    sources: ['orders'],
    hints: ['求和', '合计', '分组'],
    aliases: zhAliasesOf('v_daily_sales'),
  }
  const text = describeView(complete)
  check('有来源表时不写"未能识别"', !/未能识别/.test(text), text)

  const placeholder = {
    name: 'v_unknown_thing',
    sources: [],
    hints: [],
    aliases: zhAliasesOf('v_unknown_thing'),
  }
  const text2 = describeView(placeholder)
  check('没有来源表时明确写"未能识别"', /未能识别/.test(text2), text2)
}

console.log(`\n${'='.repeat(50)}`)
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
console.log('='.repeat(50))
if (fail > 0) process.exitCode = 1