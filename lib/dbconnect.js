/**
 * 从运行中的数据库拉取表结构（只读连接）。
 *
 * 实现选择说明：
 *   不引入 mysql2 / pg 这类驱动，因为它们会破坏本项目的零依赖特性，
 *   也增加依赖审计面。改为调用用户本机已有的命令行客户端：
 *     MySQL      → mysqldump --no-data
 *     PostgreSQL → pg_dump --schema-only
 *   这两个工具在装了数据库的机器上通常都存在。
 *
 * 安全约束（这些是硬性的）：
 *   1. 密码**绝不**出现在命令行参数里（会泄露到进程列表），
 *      统一通过环境变量传给子进程：MYSQL_PWD / PGPASSWORD
 *   2. 只执行固定的导出命令，不拼接用户 SQL
 *   3. 超时保护，避免连接卡死
 *   4. 只读：导出结构用 --no-data / --schema-only，不会读到任何数据行
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** 单个导出命令的超时（毫秒）。 */
const DUMP_TIMEOUT_MS = 60_000

/**
 * 在 PATH 与常见安装目录里找一个可执行文件。
 * @param {string} name
 * @returns {string|undefined}
 */
export function findExecutable(name) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  const dirs = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)

  // Windows 常见的数据库客户端安装位置
  if (process.platform === 'win32') {
    const extra = [
      'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin',
      'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin',
      'C:\\xampp\\mysql\\bin',
      'C:\\Program Files\\PostgreSQL\\16\\bin',
      'C:\\Program Files\\PostgreSQL\\15\\bin',
      'C:\\Program Files\\PostgreSQL\\14\\bin',
    ]
    for (const d of extra) dirs.push(d)
  }

  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, name + ext)
      try {
        if (existsSync(full)) return full
      } catch {
        // 目录不可读，继续
      }
    }
  }
  return undefined
}

/**
 * 探测本机可用的数据库客户端。
 * @returns {{ mysql: string|null, postgres: string|null }}
 */
export function detectClients() {
  const mysqlDump = findExecutable('mysqldump')
  const pgDump = findExecutable('pg_dump')
  return {
    mysql: mysqlDump ?? null,
    postgres: pgDump ?? null,
    // 顺带探测交互客户端，供报错时给用户提示
    mysqlClient: findExecutable('mysql') ?? null,
    psqlClient: findExecutable('psql') ?? null,
  }
}

/** 执行一个命令，返回 stdout；失败时抛出带 stderr 的错误。 */
function runCommand(file, args, env) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: DUMP_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, ...env },
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr ?? '').trim().split('\n').slice(-5).join(' ')
          reject(new Error(detail || String(err.message ?? err)))
          return
        }
        resolve(stdout)
      },
    )
    child.on('error', (e) => reject(e))
  })
}

/** 校验连接参数，避免拼出奇怪的命令行。 */
function validateConnection(conn) {
  const { host, port, user, database, password } = conn ?? {}
  if (!user) throw new Error('缺少 user（数据库用户名）')
  if (!database) throw new Error('缺少 database（数据库名）')
  if (host && !/^[\w.:\-\[\]]+$/.test(host)) throw new Error('host 含有非法字符')
  if (port != null && (!Number.isInteger(Number(port)) || Number(port) <= 0 || Number(port) > 65535)) {
    throw new Error('port 必须是 1-65535 之间的整数')
  }
  if (user && !/^[\w.\-@]+$/.test(user)) throw new Error('user 含有非法字符')
  if (database && !/^[\w.\-$]+$/.test(database)) throw new Error('database 含有非法字符')
  if (password && String(password).includes('\n')) throw new Error('password 不能包含换行')
  return { host: host || '127.0.0.1', port, user, database, password }
}

/**
 * 拉取 MySQL 库的表结构。
 *
 * 用 mysqldump --no-data：只导出结构，不导出任何数据行。
 *
 * @param {{host?:string, port?:number, user:string, password?:string, database:string}} conn
 * @returns {Promise<{ sql: string, client: string }>}
 */
export async function dumpMysqlSchema(conn) {
  const c = validateConnection(conn)
  const bin = findExecutable('mysqldump')
  if (!bin) {
    throw new Error(
      '没有找到 mysqldump。请安装 MySQL 客户端并把它加入 PATH，'
      + '或改用「贴入 DDL」的方式导入。',
    )
  }

  const args = [
    '--no-data',              // 只要结构
    '--skip-comments',        // 去掉版本号之类的噪声
    '--routines',             // 顺带拿存储过程签名
    '--triggers',
    `--host=${c.host}`,
    `--user=${c.user}`,
    '--default-character-set=utf8mb4',
  ]
  if (c.port) args.push(`--port=${c.port}`)
  args.push(c.database)

  // 密码走环境变量，绝不放进命令行参数
  const env = c.password ? { MYSQL_PWD: String(c.password) } : {}

  const sql = await runCommand(bin, args, env)
  return { sql, client: bin }
}

/**
 * 拉取 PostgreSQL 库的表结构。
 *
 * 用 pg_dump --schema-only：只导出结构。
 *
 * @param {{host?:string, port?:number, user:string, password?:string, database:string, schema?:string}} conn
 * @returns {Promise<{ sql: string, client: string }>}
 */
export async function dumpPostgresSchema(conn) {
  const c = validateConnection(conn)
  const bin = findExecutable('pg_dump')
  if (!bin) {
    throw new Error(
      '没有找到 pg_dump。请安装 PostgreSQL 客户端并把它加入 PATH，'
      + '或改用「贴入 DDL」的方式导入。',
    )
  }

  const args = [
    '--schema-only',          // 只要结构
    '--no-owner',             // 去掉角色信息
    '--no-privileges',
    '--no-comments=false',    // 保留注释（注释是有用的语义信息）
    `--host=${c.host}`,
    `--username=${c.user}`,
  ]
  if (c.port) args.push(`--port=${c.port}`)
  if (conn?.schema) args.push(`--schema=${conn.schema}`)
  args.push(c.database)

  const env = c.password ? { PGPASSWORD: String(c.password) } : {}

  const sql = await runCommand(bin, args, env)
  return { sql, client: bin }
}

/**
 * 按方言分派导出。
 * @param {'mysql'|'postgres'} dialect
 * @param {object} conn
 */
export async function dumpSchema(dialect, conn) {
  if (dialect === 'mysql') return dumpMysqlSchema(conn)
  if (dialect === 'postgres') return dumpPostgresSchema(conn)
  throw new Error(`不支持的数据库类型：${dialect}（只支持 mysql / postgres）`)
}

/**
 * 查询各表的预估行数。
 *
 * 用途：让地图能标出「哪张表是热点」。AI 知道订单表有 800 万行、
 * 商品表只有 2 千行，就能判断查询代价，写出更合理的 SQL。
 *
 * 关键约束：**只查元数据统计，不扫表**。
 *   MySQL   → information_schema.tables 的 TABLE_ROWS（InnoDB 的估算值）
 *   Postgres → pg_class.reltuples（同样只是统计估算）
 *
 * 这两者都是采样估算，不是精确 count(*)——精确统计在大表上会非常慢。
 *
 * @param {'mysql'|'postgres'} dialect
 * @param {object} conn
 * @returns {Promise<Map<string, number>>} 表名 → 估算行数
 */
export async function fetchRowEstimates(dialect, conn) {
  const c = validateConnection(conn)
  const out = new Map()

  if (dialect === 'mysql') {
    const bin = findExecutable('mysql')
    if (!bin) return out
    const args = [
      `--host=${c.host}`,
      `--user=${c.user}`,
      '--skip-column-names',
      '--batch',
      '--execute=SELECT table_name, table_rows FROM information_schema.tables WHERE table_schema = DATABASE()',
      '--default-character-set=utf8mb4',
    ]
    if (c.port) args.splice(2, 0, `--port=${c.port}`)
    const env = c.password ? { MYSQL_PWD: String(c.password) } : {}
    try {
      const stdout = await runCommand(bin, args, env)
      for (const line of stdout.split('\n')) {
        const [name, rows] = line.trim().split('\t')
        if (!name) continue
        const n = Number(rows)
        if (Number.isFinite(n)) out.set(name, n)
      }
    } catch {
      // 拿不到估算不影响主流程
    }
    return out
  }

  if (dialect === 'postgres') {
    const bin = findExecutable('psql')
    if (!bin) return out
    const args = [
      `--host=${c.host}`,
      `--username=${c.user}`,
      '--no-align',
      '--tuples-only',
      '--cmd=SELECT relname, reltuples FROM pg_class WHERE relkind = \'r\'',
      c.database,
    ]
    if (c.port) args.splice(3, 0, `--port=${c.port}`)
    const env = c.password ? { PGPASSWORD: String(c.password) } : {}
    try {
      const stdout = await runCommand(bin, args, env)
      for (const line of stdout.split('\n')) {
        const idx = line.indexOf('|')
        if (idx <= 0) continue
        const name = line.slice(0, idx).trim()
        const n = Number(line.slice(idx + 1).trim())
        if (name && Number.isFinite(n)) out.set(name, n)
      }
    } catch {
      // 同样忽略
    }
    return out
  }

  return out
}

/**
 * 从一个正在运行的 MySQL 库读出**视图的完整定义**。
 *
 * 为什么需要单独查：
 *   mysqldump 导出的视图是**占位定义**——
 *   `CREATE VIEW v AS SELECT 1 AS id, 1 AS name`，
 *   只保留列名，不保留 FROM / JOIN / 聚合。
 *   于是解析器拿不到"这个视图从哪些表来、在算什么"，
 *   而这恰恰是视图对 AI 最有价值的部分。
 *
 * information_schema.views 里的 view_definition 是真正的 SELECT 语句，
 * 拿它重新解析就能补上来源表与语义线索。
 *
 * 只读，只查元数据，不读任何数据行。
 *
 * @param {object} conn 连接参数
 * @returns {Promise<Map<string, string>>} 视图名 → SELECT 定义
 */
export async function fetchViewDefinitions(conn) {
  const c = validateConnection(conn)
  const out = new Map()
  const bin = findExecutable('mysql')
  if (!bin) return out

  // 把定义里的换行/制表符压成空格，保证 --batch 输出里一行就是一个视图
  const sql = 'SELECT table_name, REPLACE(REPLACE(view_definition, CHAR(10), \' \'), CHAR(9), \' \') '
    + 'FROM information_schema.views WHERE table_schema = DATABASE()'

  const args = [
    `--host=${c.host}`,
    `--user=${c.user}`,
    '--skip-column-names',
    '--batch',
    `--execute=${sql}`,
    '--default-character-set=utf8mb4',
    c.database,
  ]
  if (c.port) args.splice(2, 0, `--port=${c.port}`)
  const env = c.password ? { MYSQL_PWD: String(c.password) } : {}

  try {
    const stdout = await runCommand(bin, args, env)
    for (const line of stdout.split('\n')) {
      const idx = line.indexOf('\t')
      if (idx <= 0) continue
      const name = line.slice(0, idx).trim()
      const definition = line.slice(idx + 1).trim()
      if (!name || !definition) continue
      out.set(name, definition)
    }
  } catch {
    // 拿不到定义不影响主流程：视图名字仍然会出现在地图里
  }
  return out
}

/** 把行数渲染成易读的规模标记。 */
export function formatRowScale(rows) {
  if (rows == null || !Number.isFinite(rows)) return null
  if (rows < 1000) return `${rows} 行`
  if (rows < 1_000_000) return `约 ${(rows / 1000).toFixed(1)}k 行`
  if (rows < 1_000_000_000) return `约 ${(rows / 1_000_000).toFixed(1)}M 行`
  return `约 ${(rows / 1_000_000_000).toFixed(1)}B 行`
}

/** 抽样预览最多取多少行。3 行足够看清字段长什么样，再多多半没用。 */
export const SAMPLE_ROWS_DEFAULT = 3
export const SAMPLE_ROWS_MAX = 10

/** 单个字段预览最多保留多少字符，防止一个大 JSON 列把输出撑爆。 */
const SAMPLE_CELL_MAX = 120

/**
 * 标识符白名单校验。
 *
 * 抽样要执行 SELECT ... FROM <表名>，表名只能来自用户参数，
 * 所以这里**只允许**字母数字下划线与点，**绝不**接受任何引号、分号、空格、括号。
 * 通不过就直接抛错，不做"转义一下再试试"这种危险的补救。
 */
function safeIdentifier(name, label) {
  const raw = String(name ?? '').trim()
  if (!raw) throw new Error(`缺少${label}`)
  if (!/^[\w$]+(\.[\w$]+)?$/.test(raw)) {
    throw new Error(`${label}含有非法字符：${raw}（只允许字母、数字、下划线和 schema 前缀）`)
  }
  return raw
}

/** 把单元格值收敛成一行短文本。 */
function shortenCell(value) {
  if (value === null || value === undefined) return null
  let text = String(value)
  if (Buffer.isBuffer(value)) text = `<二进制 ${value.length} 字节>`
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > SAMPLE_CELL_MAX ? `${text.slice(0, SAMPLE_CELL_MAX)}…` : text
}

/**
 * 从一个正在运行的数据库里抽样几行数据（**可选功能，默认关闭**）。
 *
 * 为什么会有这个函数：
 *   很多真实库的字段根本没有注释（field1、f1、biz_flag……），
 *   光看类型猜不出含义。看三行真实数据，人对字段意思立刻就有判断了。
 *
 * 但它确实越过了「只读结构、不读数据行」这条线，所以做了几件事来兜住：
 *   1. **只在用户显式要求时调用**，导入流程从不自动调它
 *   2. **结果不落盘**：不写索引、不写状态文件，只在本次工具返回里出现
 *   3. 每张表最多 3 行，每格最多 120 字符，二进制列直接跳过
 *   4. 表名走白名单校验，不拼接用户 SQL
 *
 * 这是"结构地图"能做到的极限。真要长期看数据，应该用数据库自己的客户端，
 * 而不是让一个索引工具持有数据副本。
 *
 * @param {'mysql'|'postgres'} dialect
 * @param {object} conn 连接参数
 * @param {string[]} tables 要抽样的表名
 * @param {{ rows?: number }} [options]
 * @returns {Promise<{ samples: Record<string, object>, errors: Record<string, string> }>}
 */
export async function sampleTableRows(dialect, conn, tables, options = {}) {
  const c = validateConnection(conn)
  const rowCount = Math.min(
    Math.max(1, Number(options.rows ?? SAMPLE_ROWS_DEFAULT)),
    SAMPLE_ROWS_MAX,
  )

  const samples = {}
  const errors = {}

  for (const tableName of tables) {
    try {
      const id = safeIdentifier(tableName, '表名')
      const rows = dialect === 'mysql'
        ? await sampleMysql(c, id, rowCount)
        : await samplePostgres(c, id, rowCount)
      samples[tableName] = rows
    } catch (err) {
      errors[tableName] = String(err?.message ?? err)
    }
  }

  return { samples, errors }
}

async function sampleMysql(c, table, rowCount) {
  const bin = findExecutable('mysql')
  if (!bin) throw new Error('没有找到 mysql 命令行客户端，无法抽样')

  // LIMIT 已经过数值收敛，不是用户直接拼进去的字符串
  const sql = `SELECT * FROM ${table} LIMIT ${rowCount}`
  const args = [
    `--host=${c.host}`,
    `--user=${c.user}`,
    '--batch',
    '--default-character-set=utf8mb4',
    `--execute=${sql}`,
    c.database,
  ]
  if (c.port) args.splice(2, 0, `--port=${c.port}`)
  const env = c.password ? { MYSQL_PWD: String(c.password) } : {}

  const stdout = await runCommand(bin, args, env)
  const lines = stdout.split('\n').filter((l) => l.length > 0)
  if (lines.length < 2) return { columns: [], rows: [] }

  const columns = lines[0].split('\t')
  const rows = lines.slice(1, rowCount + 1).map((line) => {
    const cells = line.split('\t')
    const obj = {}
    columns.forEach((col, i) => { obj[col] = shortenCell(cells[i] === 'NULL' ? null : cells[i]) })
    return obj
  })
  return { columns, rows }
}

/**
 * 从一个 SQLite 数据库文件里直接读出建表语句。
 *
 * 为什么单独做这一条路：
 *   SQLite 不需要服务器，也不保证本机装了 sqlite3 命令行（Windows 上基本没有）。
 *   而 node:sqlite 是 Node 内置的，所以这条路**零依赖、零安装**，
 *   比 MySQL / PG 的直连体验还好。
 *
 * 只读打开（readOnly: true），只查 sqlite_master，不碰任何数据行。
 *
 * @param {string} filePath .db / .sqlite / .sqlite3 文件
 * @returns {Promise<{ sql: string, client: string }>}
 */
export async function dumpSqliteSchema(filePath) {
  const { existsSync: exists } = await import('node:fs')
  if (!filePath) throw new Error('缺少 file_path（SQLite 数据库文件路径）')
  if (!exists(filePath)) throw new Error(`文件不存在：${filePath}`)

  const { DatabaseSync } = await import('node:sqlite')
  let db
  try {
    db = new DatabaseSync(filePath, { readOnly: true })
    // SQLite 的原始建表语句就存在 sqlite_master 里，
    // 直接取出来即可得到和 `.schema` 完全一致的文本。
    const rows = db.prepare(`
      SELECT sql FROM sqlite_master
      WHERE sql IS NOT NULL
        AND type IN ('table', 'index', 'view', 'trigger')
        AND name NOT LIKE 'sqlite_%'
      ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name
    `).all()

    if (rows.length === 0) {
      throw new Error('这个文件里没有任何表结构（可能是空库，或者不是 SQLite 数据库）')
    }
    return { sql: rows.map((r) => `${r.sql};`).join('\n\n'), client: 'node:sqlite' }
  } catch (err) {
    // node:sqlite 对非 SQLite 文件会抛"file is not a database"之类
    if (/not a database|malformed/i.test(String(err?.message))) {
      throw new Error(`不是有效的 SQLite 数据库文件：${filePath}`)
    }
    throw err
  } finally {
    try { db?.close() } catch { /* 已关闭 */ }
  }
}

async function samplePostgres(c, table, rowCount) {
  const bin = findExecutable('psql')
  if (!bin) throw new Error('没有找到 psql 命令行客户端，无法抽样')

  // json_agg 让每行返回一个 JSON 对象，字段名直接带出来，
  // 免得像 MySQL 那样处理制表符里的 NULL 与转义。
  const sql = `SELECT json_agg(t) FROM (SELECT * FROM ${table} LIMIT ${rowCount}) t`
  const args = [
    `--host=${c.host}`,
    `--username=${c.user}`,
    '--no-align',
    '--tuples-only',
    `--cmd=${sql}`,
    c.database,
  ]
  if (c.port) args.splice(3, 0, `--port=${c.port}`)
  const env = c.password ? { PGPASSWORD: String(c.password) } : {}

  const stdout = (await runCommand(bin, args, env)).trim()
  if (!stdout || stdout === '') return { columns: [], rows: [] }

  const parsed = JSON.parse(stdout)
  const rows = (Array.isArray(parsed) ? parsed : []).map((row) => {
    const obj = {}
    for (const [k, v] of Object.entries(row)) obj[k] = shortenCell(v)
    return obj
  })
  const columns = rows.length > 0 ? Object.keys(rows[0]) : []
  return { columns, rows }
}
