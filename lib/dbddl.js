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
    // /* 块注释 */
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1
      i += 2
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
 * 解析一条 CREATE TABLE 语句。
 * @param {string} stmt 单条语句（已去注释）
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
      columns.push({
        name: colName,
        type: colType,
        nullable: !/\bNOT\s+NULL\b/i.test(line),
        autoIncrement: /\bAUTO_INCREMENT\b/i.test(line),
        default: (line.match(/\bDEFAULT\s+('(?:[^'\\]|\\.)*'|[^\s,]+)/i) ?? [])[1] ?? null,
        comment: extractComment(line),
        primary: /\bPRIMARY\s+KEY\b/i.test(line),
      })
    }
  }

  // 单字段主键写在字段行上的情况
  for (const c of columns) {
    if (c.primary && !primaryKey.includes(c.name)) primaryKey.push(c.name)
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
 * 解析一段 SQL 脚本，返回所有表定义。
 *
 * @param {string} sql
 * @returns {{ tables: object[], errors: string[] }}
 */
export function parseDdl(sql) {
  const clean = stripComments(String(sql ?? ''))
  const tables = []
  const errors = []
  const tableComments = new Map()

  // 按分号切语句（忽略括号与引号内的分号）
  const statements = splitTopLevel(clean, ';')

  for (const stmt of statements) {
    const text = stmt.trim()
    if (!text) continue

    // PostgreSQL 的表注释：COMMENT ON TABLE t IS '...'
    const commentMatch = text.match(
      /^COMMENT\s+ON\s+TABLE\s+([`"\w.]+)\s+IS\s+'((?:[^'\\]|\\.|'')*)'/i,
    )
    if (commentMatch) {
      const name = commentMatch[1].split('.').map(unquote).pop()
      tableComments.set(name, commentMatch[2].replace(/''/g, "'").replace(/\\'/g, "'"))
      continue
    }

    if (!/^CREATE\s+(?:TEMPORARY\s+)?TABLE/i.test(text)) continue
    try {
      const table = parseCreateTable(text)
      if (table) tables.push(table)
      else errors.push(`无法解析：${text.slice(0, 80)}…`)
    } catch (err) {
      errors.push(`解析出错：${String(err?.message ?? err)}`)
    }
  }

  // 回填 COMMENT ON TABLE 的注释（若 DDL 内没有自带注释）
  for (const table of tables) {
    if (!table.comment && tableComments.has(table.name)) {
      table.comment = tableComments.get(table.name)
    }
  }

  return { tables, errors }
}

/**
 * 把表定义渲染成索引用的文本。
 *
 * 这段文本会进全文索引，所以要把"这张表能干什么"的信息写足：
 * 表名、注释、字段名与注释、主键、外键指向。
 */
export function describeTable(table) {
  const lines = []
  const title = table.schema ? `${table.schema}.${table.name}` : table.name
  lines.push(`表 ${title}${table.comment ? `：${table.comment}` : ''}`)

  if (table.primaryKey.length) {
    lines.push(`主键：${table.primaryKey.join(', ')}`)
  }

  lines.push('字段：')
  for (const c of table.columns) {
    const bits = [`${c.name} ${c.type}`]
    if (c.primary || table.primaryKey.includes(c.name)) bits.push('主键')
    if (!c.nullable) bits.push('非空')
    if (c.autoIncrement) bits.push('自增')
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
