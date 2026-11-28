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

/** 把行数渲染成易读的规模标记。 */
export function formatRowScale(rows) {
  if (rows == null || !Number.isFinite(rows)) return null
  if (rows < 1000) return `${rows} 行`
  if (rows < 1_000_000) return `约 ${(rows / 1000).toFixed(1)}k 行`
  if (rows < 1_000_000_000) return `约 ${(rows / 1_000_000).toFixed(1)}M 行`
  return `约 ${(rows / 1_000_000_000).toFixed(1)}B 行`
}
