/**
 * SQL DDL 解析：把 CREATE TABLE 语句解析成结构化的表定义。
 *
 * 支持 MySQL 与 PostgreSQL 两种方言。目标是拿到：
 *   - 表名、表注释
 *   - 字段名、类型、是否主键、是否可空、注释
 *   - 外键关系（这是"表之间怎么连"的关键，也是路由树的价值所在）
 *
 * 只做结构解析，绝不执行任何 SQL。
 */

/**
 * 去掉 SQL 注释，但保留字符串字面量内的内容。
 *
 * 有一个必须特殊处理的例外：**MySQL 的版本条件注释** `/*!50001 ... *\/`。
 *
 * 它不是注释，是「MySQL 5.0.1 及以上才执行的 SQL」。mysqldump 导出视图时
 * 正是这样包起来的：
 *
 *   /*!50001 CREATE VIEW `v_customer_orders` AS SELECT 1 AS `id`*\/;
 *
 * 如果当普通块注释整段删掉，**从真实 MySQL 导出的视图会一个都不剩**。
 * 所以这里要把它展开成真正的语句（去掉 `/*!` 和版本号，留下内容）。
 *
 * `/*+ HINT *\/` 这类优化器提示仍然当注释丢掉——它不是可执行语句。
 *
 * @param {string} sql
 */
export function stripComments(sql) {
  let out = ''
  let i = 0
  const n = sql.length
  while (i < n) {
    const ch = sql[i]
    const next = sql[i + 1]

    // -- 行注释
    if (ch === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') i += 1
      continue
    }
    // # 行注释（MySQL）
    if (ch === '#') {
      while (i < n && sql[i] !== '\n') i += 1
      continue
    }
    // 块注释，或 MySQL 版本条件注释
    if (ch === '/' && next === '*') {
      const isConditional = sql[i + 2] === '!'
      let start = i + 2
      if (isConditional) {
        start = i + 3
        // 跳过可选的 5 位版本号（/*!50001 ...）
        while (start < n && sql[start] >= '0' && sql[start] <= '9') start += 1
        // 跳过版本号后面的空白，但保留一个空格以隔开相邻 token
        while (start < n && (sql[start] === ' ' || sql[start] === '\t')) start += 1
        out += ' '
      }
      let end = start
      while (end < n && !(sql[end] === '*' && sql[end + 1] === '/')) end += 1
      // 条件注释：保留内容；普通注释：丢弃
      if (isConditional) out += sql.slice(start, end)
      i = end + 2
      continue
    }
    // 字符串字面量原样保留
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i += 1
      while (i < n) {
        if (sql[i] === '\\' && quote !== '`') {
          out += sql[i] + (sql[i + 1] ?? '')
          i += 2
          continue
        }
        out += sql[i]
        if (sql[i] === quote) { i += 1; break }
        i += 1
      }
      continue
    }
    out += ch
    i += 1
  }
  return out
}

/** 按顶层逗号切分（忽略括号内的逗号）。 */
function splitTopLevel(text, delimiter = ',') {
  const parts = []
  let depth = 0
  let cur = ''
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === quote && text[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue }
    if (ch === '(') depth += 1
    if (ch === ')') depth -= 1
    if (ch === delimiter && depth === 0) {
      parts.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push(cur)
  return parts
}

/** 去掉标识符两端的引号。 */
function unquote(name) {
  return String(name ?? '').trim().replace(/^[`"[]|[`"\]]$/g, '').replace(/^[`"]|[`"]$/g, '')
}

/** 从形如 `name` type COMMENT '...' 的片段里取注释。 */
function extractComment(text) {
  const m = text.match(/COMMENT\s*=?\s*'((?:[^'\\]|\\.)*)'/i)
  return m ? m[1].replace(/\\'/g, "'").replace(/''/g, "'") : ''
}

/**
 * 从字段定义里取默认值。
 *
 * 要处理 SQLite / PG 常见的括号写法：`DEFAULT (datetime('now'))`。
 * 注意不能简单用 `\([^)]*\)` —— 内层还有括号（`datetime('now')`），
 * 那样会在第一个 `)` 处就截断，把默认值切坏。这里按括号配对来找。
 */
function extractDefault(line) {
  const m = line.match(/\bDEFAULT\s+(.)/i)
  if (!m) return null
  const start = m.index + m[0].length - 1
  const first = line[start]

  if (first === '(') {
    let depth = 0
    let quote = null
    for (let i = start; i < line.length; i += 1) {
      const ch = line[i]
      if (quote) {
        if (ch === quote && line[i - 1] !== '\\') quote = null
        continue
      }
      if (ch === "'" || ch === '"') { quote = ch; continue }
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) return line.slice(start + 1, i).trim()
      }
    }
    return line.slice(start)
  }

  if (first === "'" || first === '"') {
    // 字符串常量：找到配对的引号
    let i = start + 1
    while (i < line.length) {
      if (line[i] === first && line[i - 1] !== '\\') break
      i += 1
    }
    return line.slice(start, i + 1)
  }

  // 裸值：NULL / 0 / CURRENT_TIMESTAMP / nextval(...) 之类
  const bare = line.slice(start).match(/^[^\s,]+/)
    ?? line.slice(start).match(/^\w+(\([^)]*\))?/)
  return bare ? bare[0] : null
}

/**
 * 解析一条 CREATE TABLE 语句。
 * @param {string} stmt 单条语句（注释由外层预先去掉，但注释前缀已还原）
 * @returns {object|null}
 */
function parseCreateTable(stmt) {
  // 表名：CREATE TABLE [IF NOT EXISTS] `schema`.`table` (
  const head = stmt.match(
    /CREATE\s+(?:TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.[\]]+)\s*\(/i,
  )
  if (!head) return null

  const rawName = head[1]
  const nameParts = rawName.split('.').map(unquote).filter(Boolean)
  const table = nameParts.pop()
  const schema = nameParts.pop() ?? null

  // 取出括号内的定义体
  const bodyStart = stmt.indexOf('(', head.index + head[0].length - 1)
  if (bodyStart < 0) return null
  let depth = 0
  let bodyEnd = -1
  for (let i = bodyStart; i < stmt.length; i += 1) {
    if (stmt[i] === '(') depth += 1
    else if (stmt[i] === ')') {
      depth -= 1
      if (depth === 0) { bodyEnd = i; break }
    }
  }
  if (bodyEnd < 0) return null

  const body = stmt.slice(bodyStart + 1, bodyEnd)
  const tail = stmt.slice(bodyEnd)

  const columns = []
  const primaryKey = []
  const foreignKeys = []
  const uniques = []
  const indexes = []

  for (const raw of splitTopLevel(body)) {
    const line = raw.trim()
    if (!line) continue

    // 主键
    const pk = line.match(/^(?:CONSTRAINT\s+[`"\w]+\s+)?PRIMARY\s+KEY\s*\(([^)]*)\)/i)
    if (pk) {
      for (const c of splitTopLevel(pk[1])) primaryKey.push(unquote(c))
      continue
    }

    // 外键
    const fk = line.match(
      /^(?:CONSTRAINT\s+([`"\w]+)\s+)?FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([`"\w.]+)\s*(?:\(([^)]*)\))?/i,
    )
    if (fk) {
      foreignKeys.push({
        name: fk[1] ? unquote(fk[1]) : null,
        columns: splitTopLevel(fk[2]).map(unquote),
        refTable: fk[3].split('.').map(unquote).pop(),
        refColumns: fk[4] ? splitTopLevel(fk[4]).map(unquote) : [],
      })
      continue
    }

    // 唯一约束
    const uq = line.match(/^(?:CONSTRAINT\s+([`"\w]+)\s+)?UNIQUE(?:\s+(?:KEY|INDEX)\s+([`"\w]+))?\s*\(([^)]*)\)/i)
    if (uq) {
      uniques.push({ name: unquote(uq[2] ?? uq[1] ?? ''), columns: splitTopLevel(uq[3]).map(unquote) })
      continue
    }

    // 普通索引
    const ix = line.match(/^(?:KEY|INDEX)\s+([`"\w]+)\s*\(([^)]*)\)/i)
    if (ix) {
      indexes.push({ name: unquote(ix[1]), columns: splitTopLevel(ix[2]).map((c) => unquote(c.split('(')[0])) })
      continue
    }

    // 跳过其他表级约束
    if (/^(CONSTRAINT|CHECK|FULLTEXT|SPATIAL)\b/i.test(line)) continue

    // 字段定义：name type [constraints]
    const col = line.match(/^([`"\w]+)\s+([\w]+(?:\s*\([^)]*\))?(?:\s+UNSIGNED)?(?:\[\])?)/i)
    if (col) {
      const colName = unquote(col[1])
      const colType = col[2].replace(/\s+/g, ' ')
      const isPrimary = /\bPRIMARY\s+KEY\b/i.test(line)
      const column = {
        name: colName,
        type: colType,
        nullable: !/\bNOT\s+NULL\b/i.test(line),
        autoIncrement: /\bAUTO_INCREMENT\b/i.test(line) || /\bAUTOINCREMENT\b/i.test(line),
        default: extractDefault(line),
        comment: extractComment(line),
        primary: isPrimary,
      }

      // 列级 UNIQUE（SQLite 与 PG 都允许直接写在列上）：`email TEXT NOT NULL UNIQUE`
      //
      // 必须认出来，否则索引分析会漏掉"唯一约束本身就是索引"这一事实，
      // 进而对同一列报出错误的"缺索引"或"重复索引"。
      // 主键本身已是唯一索引，带 PRIMARY KEY 的列不再另记 UNIQUE。
      if (!isPrimary && /\bUNIQUE\b/i.test(line)) column.unique = true

      columns.push(column)
    }
  }

  // 单字段主键写在字段行上的情况
  for (const c of columns) {
    if (c.primary && !primaryKey.includes(c.name)) primaryKey.push(c.name)
    // 列级 UNIQUE 收进 uniques，让下游（索引分析、渲染）只有一条数据来源
    if (c.unique && !uniques.some((u) => u.columns.length === 1 && u.columns[0] === c.name)) {
      uniques.push({ name: '', columns: [c.name], fromColumn: true })
    }
  }

  // 外键写在字段行上的情况：col INT REFERENCES other(id)
  // 注意：表级 CONSTRAINT 行也可能被这条正则命中，所以要和已解析的外键去重。
  const fkKeys = new Set(
    foreignKeys.map((fk) => `${fk.columns.join(',')}->${fk.refTable}`),
  )
  for (const raw of splitTopLevel(body)) {
    const line = raw.trim()
    // 表级 CONSTRAINT 行已在上面的循环里处理过，这里跳过
    if (/^(?:CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|KEY|INDEX|CHECK)\b/i.test(line)) continue

    const inlineRef = line.match(
      /^([`"\w]+)\s+[\w]+[^,]*?\bREFERENCES\s+([`"\w.]+)\s*\(([^)]*)\)/i,
    )
    if (!inlineRef) continue

    const cols = [unquote(inlineRef[1])]
    const refTable = inlineRef[2].split('.').map(unquote).pop()
    const key = `${cols.join(',')}->${refTable}`
    if (fkKeys.has(key)) continue
    fkKeys.add(key)
    foreignKeys.push({
      name: null,
      columns: cols,
      refTable,
      refColumns: splitTopLevel(inlineRef[3]).map(unquote),
    })
  }

  const tableComment = extractComment(tail) || extractComment(stmt.slice(0, bodyStart))

  return {
    name: table,
    schema,
    comment: tableComment,
    columns,
    primaryKey,
    foreignKeys,
    uniques,
    indexes,
  }
}

/**
 * 解析 CREATE VIEW 语句，只取视图名、注释、来源表和**语义线索**。
 *
 * 视图不展开定义（那通常是几百行 SQL，进索引会淹没其他内容），
 * 但要从中提取"这个视图在算什么"——这恰恰是 AI 最需要的。
 *
 * 语义线索来自：聚合函数（SUM/COUNT/AVG）、WHERE 条件、GROUP BY 字段。
 */
function parseCreateView(stmt) {
  const head = stmt.match(
    /CREATE\s+(?:OR\s+REPLACE\s+)?(?:ALGORITHM\s*=\s*\w+\s+)?(?:DEFINER\s*=\s*\S+\s+)?VIEW\s+([`"\w.]+)/i,
  )
  if (!head) return null

  const nameParts = head[1].split('.').map(unquote).filter(Boolean)
  const name = nameParts.pop()

  // 从 AS SELECT ... FROM a JOIN b 里粗取来源表。
  //
  // 要处理两类写法：
  //   手写 SQL：      FROM customers c LEFT JOIN orders o ...
  //   MySQL 元数据：  from (`customers` `c` left join `orders` `o` on(...))
  //                  —— 注意 FROM 后面**紧跟括号**，所以必须允许 `\(?`，
  //                  否则只能匹配到 JOIN 后面的表，FROM 那张表会被漏掉。
  const froms = new Set()
  const fromRe = /\b(?:FROM|JOIN)\s*\(?\s*([`"\w.]+)/gi
  const SQL_KEYWORDS = new Set([
    'select', 'from', 'join', 'where', 'group', 'order', 'having', 'union',
    'lateral', 'with', 'values', 'dual', 'as',
  ])
  let m
  while ((m = fromRe.exec(stmt))) {
    const t = m[1].split('.').map(unquote).pop()
    if (!t || /^\($/.test(t)) continue
    // 子查询会写成 FROM (SELECT ...)，跳过关键字，不要把 select 当表名
    if (SQL_KEYWORDS.has(t.toLowerCase())) continue
    froms.add(t)
  }

  // 语义线索：把 SQL 里的聚合与条件翻译成人能问的话
  const hints = []
  if (/\bSUM\s*\(/i.test(stmt)) hints.push('求和', '合计', '累计', '总额', '总计')
  if (/\bCOUNT\s*\(/i.test(stmt)) hints.push('计数', '数量', '条数', '统计')
  if (/\bAVG\s*\(/i.test(stmt)) hints.push('平均', '均值')
  if (/\bMAX\s*\(/i.test(stmt)) hints.push('最大', '最高')
  if (/\bMIN\s*\(/i.test(stmt)) hints.push('最小', '最低')
  if (/\bGROUP\s+BY\b/i.test(stmt)) hints.push('汇总', '分组', '按')
  if (/\bIS\s+NOT\s+NULL\b/i.test(stmt)) hints.push('已', '完成')
  if (/\bWHERE\b/i.test(stmt)) hints.push('筛选', '条件')
  if (/\bLEFT\s+JOIN\b/i.test(stmt)) hints.push('关联', '包含全部')

  return {
    name,
    comment: '',
    sources: [...froms],
    hints,
  }
}

/**
 * 从 `information_schema.views.view_definition` 的裸 SELECT 定义重建视图信息。
 *
 * 和 parseCreateView 的区别：那边吃的是 `CREATE VIEW x AS SELECT ...`，
 * 这里吃的是**只有 SELECT 部分**的字符串（MySQL 元数据表里就存这个）。
 * 两者共用同一套来源表与语义抽取逻辑，所以这里直接复用 parseCreateView。
 *
 * @param {string} name 视图名
 * @param {string} definition 裸 SELECT 语句
 * @returns {{ sources: string[], hints: string[] }}
 */
export function parseCreateViewFromDefinition(name, definition) {
  const stmt = String(definition ?? '').trim()
  if (!stmt) return { sources: [], hints: [] }
  // 补一个最小前缀，让 parseCreateView 能走同一条路
  const parsed = parseCreateView(`CREATE VIEW \`${name}\` AS ${stmt}`)
  if (!parsed) return { sources: [], hints: [] }
  return { sources: parsed.sources, hints: parsed.hints }
}

/**
 * 解析一段 SQL 脚本，返回所有表定义。
 *
 * 同时抽取视图与存储过程的签名——只要"叫什么、从哪来"，
 * 不要把实现体塞进索引。
 *
 * @param {string} sql
 * @returns {{ tables: object[], views: object[], routines: object[], errors: string[] }}
 */
export function parseDdl(sql) {
  const clean = stripComments(String(sql ?? ''))
  const tables = []
  const views = []
  const routines = []
  const errors = []
  const tableComments = new Map()
  const viewComments = new Map()
  /** 独立的 CREATE INDEX 语句：表名 → 索引列表。SQLite / PG 常用这种写法。 */
  const standaloneIndexes = new Map()
  /** 系统对象前缀：这些表由数据库自己管理，不该进用户的地图。 */
  const SYSTEM_TABLE = /^(sqlite_|pg_|information_schema\.)/i

  // 按分号切语句（忽略括号与引号内的分号）
  const statements = splitTopLevel(clean, ';')

  for (const stmt of statements) {
    const text = stmt.trim()
    if (!text) continue

    // 独立的 CREATE INDEX（SQLite / PG 常见，MySQL 少见）
    // CREATE [UNIQUE] INDEX [IF NOT EXISTS] name ON table (cols)
    const idxMatch = text.match(
      /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\w.]+)\s+ON\s+([`"\w.]+)\s*\(([^)]*)\)/i,
    )
    if (idxMatch) {
      const tableName = idxMatch[3].split('.').map(unquote).pop()
      const columns = splitTopLevel(idxMatch[4])
        // 索引列可能带 DESC / ASC / 排序规则，只取列名
        .map((c) => unquote(c.trim().split(/\s+/)[0]))
        .filter(Boolean)
      if (!standaloneIndexes.has(tableName)) standaloneIndexes.set(tableName, [])
      standaloneIndexes.get(tableName).push({
        name: unquote(idxMatch[2].split('.').pop()),
        columns,
        unique: Boolean(idxMatch[1]),
      })
      continue
    }

    // PostgreSQL 的表注释：COMMENT ON TABLE t IS '...'
    const commentMatch = text.match(
      /^COMMENT\s+ON\s+TABLE\s+([`"\w.]+)\s+IS\s+'((?:[^'\\]|\\.|'')*)'/i,
    )
    if (commentMatch) {
      const name = commentMatch[1].split('.').map(unquote).pop()
      tableComments.set(name, commentMatch[2].replace(/''/g, "'").replace(/\\'/g, "'"))
      continue
    }

    // PostgreSQL 的视图注释：COMMENT ON VIEW v IS '...'
    const viewCommentMatch = text.match(
      /^COMMENT\s+ON\s+VIEW\s+([`"\w.]+)\s+IS\s+'((?:[^'\\]|\\.|'')*)'/i,
    )
    if (viewCommentMatch) {
      const name = viewCommentMatch[1].split('.').map(unquote).pop()
      viewComments.set(name, viewCommentMatch[2].replace(/''/g, "'").replace(/\\'/g, "'"))
      continue
    }

    // 视图
    if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:ALGORITHM|DEFINER|VIEW)/i.test(text)) {
      const view = parseCreateView(text)
      if (view) views.push(view)
      continue
    }

    // 存储过程 / 函数：只取签名
    const routineMatch = text.match(
      /^CREATE\s+(?:OR\s+REPLACE\s+)?(PROCEDURE|FUNCTION)\s+([`"\w.]+)\s*\(([^)]*)\)/i,
    )
    if (routineMatch) {
      const kind = routineMatch[1].toUpperCase()
      const rName = routineMatch[2].split('.').map(unquote).pop()
      const params = routineMatch[3].trim()
      routines.push({ kind, name: rName, params })
      continue
    }

    if (!/^CREATE\s+(?:TEMPORARY\s+)?TABLE/i.test(text)) continue
    try {
      const table = parseCreateTable(text)
      if (table) {
        // SQLite 的 sqlite_sequence、PG 的 pg_* 都是系统表，.schema 里会带出来，
        // 但它们不是用户的数据结构，进地图只会添乱。
        if (SYSTEM_TABLE.test(table.name)) continue
        tables.push(table)
      } else {
        errors.push(`无法解析：${text.slice(0, 80)}…`)
      }
    } catch (err) {
      errors.push(`解析出错：${String(err?.message ?? err)}`)
    }
  }

  // 回填 COMMENT ON TABLE 的注释（若 DDL 内没有自带注释）
  for (const table of tables) {
    if (!table.comment && tableComments.has(table.name)) {
      table.comment = tableComments.get(table.name)
    }

    // 合并独立的 CREATE INDEX：不重复已有的（表内定义的）索引
    const extra = standaloneIndexes.get(table.name) ?? []
    for (const idx of extra) {
      const colsKey = idx.columns.join(',').toLowerCase()
      if (idx.unique) {
        const exists = table.uniques.some((u) => u.columns.join(',').toLowerCase() === colsKey)
        const isPk = table.primaryKey.join(',').toLowerCase() === colsKey
        if (!exists && !isPk) table.uniques.push({ name: idx.name, columns: idx.columns })
      } else {
        const exists = table.indexes.some((i) => i.columns.join(',').toLowerCase() === colsKey)
        if (!exists) table.indexes.push({ name: idx.name, columns: idx.columns })
      }
    }
  }
  for (const view of views) {
    if (!view.comment && viewComments.has(view.name)) {
      view.comment = viewComments.get(view.name)
    }
  }

  return { tables, views, routines, errors }
}

/**
 * 把视图渲染成索引文本。
 *
 * 重点写清"这个视图在算什么、从哪些表来"，而不是展开它的 SQL。
 * 语义线索、来源表、以及从视图名推断的中文场景都要写进去——
 * 否则用户问「每天销售额」时，即使路由选对了分区，
 * 在视图内容里也检索不到东西。
 */
export function describeView(view) {
  const lines = [`视图 ${view.name}${view.comment ? `：${view.comment}` : ''}`]

  // 中文说法必须写进索引文本，理由和表一样：
  // 标签只决定"选哪个分区"，召回靠的是这段文本。
  // 视图名是英文（v_daily_sales），不写「每天」「销售额」就一条也搜不到。
  const aliases = view.aliases ?? []
  if (aliases.length) lines.push(`中文说法：${aliases.join('、')}`)
  if (view.hints?.length) lines.push(`用途：${view.hints.join('、')}`)
  if (view.sources.length) {
    lines.push(`来源于表：${view.sources.join('、')}`)
  } else {
    lines.push('来源于表：（未能识别）')
  }
  return lines.join('\n')
}

/** 把存储过程/函数渲染成索引文本。 */
export function describeRoutine(routine) {
  const label = routine.kind === 'PROCEDURE' ? '存储过程' : '函数'
  const params = routine.params || '无参数'
  return `${label} ${routine.name}（${params}）`
}

/**
 * 把表定义渲染成索引用的文本。
 *
 * 这段文本会进全文索引，所以要把"这张表能干什么"的信息写足：
 * 表名、注释、规模、字段名与注释、主键、外键指向、索引。
 *
 * 特别重要的一点：**反向关联也要写进来**。
 * FTS 是单向的——orders 的字段里没有 order_items，
 * 不补「被引用」这一段，在 orders 里就永远搜不到「明细」，
 * 问「订单和订单明细怎么关联」时会漏掉最关键的那张表。
 *
 * @param {object} table
 * @param {{
 *   rows?: number,
 *   rowLabel?: string,
 *   aliases?: string[],
 *   referencedBy?: Array<{ from: string, columns: string[], refColumns: string[], source?: string }>,
 *   neighbours?: Map<string, { via: string[], dir: 'in'|'out' }>,
 * }} [meta] 可选的规模与关联信息
 */
export function describeTable(table, meta = {}) {
  const lines = []
  const title = table.schema ? `${table.schema}.${table.name}` : table.name
  const scale = meta.rowLabel ? `（${meta.rowLabel}）` : ''
  lines.push(`表 ${title}${scale}${table.comment ? `：${table.comment}` : ''}`)

  // 中文说法必须写进索引文本，而不只是写进节点标签。
  //
  // 原因：标签只参与"选哪个分区"，真正召回内容靠的是这段文本。
  // 如果这里不写「订单」，用户问「订单」时路由选对了分区，
  // 进到叶子里却一条都检索不到，最后返回空结果。
  // 没有中文注释的库（SQLite 全都没有注释）尤其依赖这一行。
  const aliases = meta.aliases ?? []
  if (aliases.length) {
    lines.push(`中文说法：${aliases.join('、')}`)
  }

  if (table.primaryKey.length) {
    lines.push(`主键：${table.primaryKey.join(', ')}`)
  }

  lines.push('字段：')
  for (const c of table.columns) {
    const bits = [`${c.name} ${c.type}`]
    if (c.primary || table.primaryKey.includes(c.name)) bits.push('主键')
    if (!c.nullable) bits.push('非空')
    if (c.autoIncrement) bits.push('自增')
    if (c.unique) bits.push('唯一')
    if (c.default != null) bits.push(`默认 ${c.default}`)
    if (c.comment) bits.push(c.comment)
    lines.push(`  - ${bits.join(' · ')}`)
  }

  if (table.foreignKeys.length) {
    lines.push('关联：')
    for (const fk of table.foreignKeys) {
      const from = fk.columns.join(', ')
      const to = fk.refColumns.length ? `${fk.refTable}(${fk.refColumns.join(', ')})` : fk.refTable
      lines.push(`  - ${from} → ${to}`)
    }
  }

  // 反向关联：谁引用了我。
  // 这一段既补充检索文本，也直接回答"我这张表的明细存在哪"。
  const referencedBy = meta.referencedBy ?? []
  if (referencedBy.length) {
    lines.push('被引用：')
    for (const fk of referencedBy) {
      const via = fk.columns.join(', ')
      const mark = fk.source === 'name' ? '（按字段名推断）' : ''
      lines.push(`  - ${fk.from}.${via} → ${table.name}${mark}`)
    }
  }

  // 相邻表一览：一行说清"从这张表还能走到哪"
  const neighbours = meta.neighbours
  if (neighbours && neighbours.size > 0) {
    const items = [...neighbours.entries()].map(([name, info]) => (
      info.dir === 'in' ? `${name}（${info.via.join(',')} 指向本表）` : `${name}（经 ${info.via.join(',')}）`
    ))
    lines.push(`相邻表：${items.join('、')}`)
  }

  if (table.uniques.length) {
    lines.push(`唯一约束：${table.uniques.map((u) => u.columns.join('+')).join('；')}`)
  }
  if (table.indexes.length) {
    lines.push(`索引：${table.indexes.map((i) => i.columns.join('+')).join('；')}`)
  }

  return lines.join('\n')
}

/**
 * 从表推断它所属的业务域。
 *
 * 优先用表注释，其次用表名前缀（orders / order_items 都属于 order 域）。
 */
export function inferDomain(table) {
  if (table.comment) return table.comment.split(/[，,。.:：]/)[0].trim().slice(0, 20)

  // 表名前缀：去掉 _items / _detail 之类的后缀，取第一个下划线前的词
  const base = table.name.replace(/_\d+$/, '')
  const parts = base.split('_')
  if (parts.length >= 2) {
    // 复数归并：orders → order
    const head = parts[0].replace(/s$/, '')
    return head
  }
  return table.name.replace(/s$/, '')
}

export { splitTopLevel, unquote }
