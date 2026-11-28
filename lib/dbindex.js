/**
 * 索引与慢查询线索：从 schema 静态推断"哪些查询可能慢"。
 *
 * 为什么这个功能属于"数据库地图"的职责：
 *   地图要回答的不只是"数据在哪"，还有"这么查会不会慢"。
 *   AI 写完 SQL 才发现全表扫描，代价比提前知道大得多。
 *
 * 关键约束：**全部是静态推断，连一下数据库都不需要**。
 *   只看 CREATE TABLE 里的索引定义与列类型，不查数据、不看执行计划。
 *   所以结论一律标成"可能"——它给的是方向，不是测出来的事实。
 *
 * 推断分三类：
 *   1. 外键列没有索引 → JOIN / 级联删除 / 反查都会全表扫描（最严重）
 *   2. 唯一约束已有索引，又重复建了普通索引 → 写入变慢，纯浪费
 *   3. 低区分度列上建索引 → 选择性差，优化器多半不走，白占空间
 */

/** 严重程度排序用的权重。 */
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 }

/** 这几类列名几乎不可能是高区分度的，单独识别。 */
const BOOLEAN_LIKE = /^(is_|has_|can_|enable|enabled|active|deleted|valid|visible|published|locked)/i
const STATUS_LIKE = /(^|_)(status|state|state_code|type|kind|level|gender|sex)($|_)/i
const TINY_INT_TYPE = /^(tinyint|smallint|bit|boolean|bool)\b/i

/**
 * 分析一组表定义。
 *
 * @param {Array<object>} tables parseDdl 的表定义
 * @param {Array<{ from: string, to: string, columns: string[], source: string }>} [edges] 关联边
 * @param {{ dialect?: 'mysql'|'postgres'|'sqlite' }} [options]
 * @returns {{
 *   findings: Array<{
 *     severity: 'high'|'medium'|'low',
 *     kind: string, table: string, columns: string[], detail: string, suggestion: string
 *   }>,
 *   summary: Record<string, number>,
 * }}
 */
export function analyzeIndexes(tables, edges = [], options = {}) {
  const findings = []
  const byName = new Map(tables.map((t) => [t.name, t]))
  const dialect = options.dialect ?? 'mysql'

  /** MySQL 的 DROP INDEX 要写 ON table；PG 不用。 */
  const dropIndex = (name, table) => (dialect === 'postgres'
    ? `DROP INDEX ${name};`
    : `DROP INDEX ${name} ON ${table};`)

  /** 一张表上所有可用索引覆盖的列集合（每个索引一个数组）。 */
  const indexColumnsOf = (table) => {
    const sets = []
    if (table.primaryKey?.length) sets.push(table.primaryKey)
    for (const u of table.uniques ?? []) if (u.columns?.length) sets.push(u.columns)
    for (const i of table.indexes ?? []) if (i.columns?.length) sets.push(i.columns)
    return sets
  }

  /**
   * 某个列组合是否被索引覆盖。
   *
   * 只认「最左前缀」：复合索引 (a, b) 能服务 a 和 (a,b)，
   * 但不能服务单独的 b。这是 B+ 树索引的硬规则，写错了会给出错误的"已覆盖"。
   */
  const isIndexed = (table, columns) => {
    const need = columns.map((c) => String(c).toLowerCase())
    return indexColumnsOf(table).some((cols) => {
      const have = cols.map((c) => String(c).toLowerCase())
      if (have.length < need.length) return false
      return need.every((c, i) => have[i] === c)
    })
  }

  // ---- 1. 外键列没有索引 ----
  //
  // 这是关系型数据库里最常见也最被低估的性能坑：
  // 外键约束只保证引用完整性，MySQL 不会自动为外键列建索引（PG 也不会）。
  // 结果就是 JOIN 的从表一侧、父表删除时的级联检查、反查子表，全都是全表扫描。
  const seenFk = new Set()
  for (const edge of edges) {
    const parent = byName.get(edge.from)
    if (!parent) continue
    const key = `${edge.from}.${edge.columns.join(',')}`
    if (seenFk.has(key)) continue
    seenFk.add(key)

    if (isIndexed(parent, edge.columns)) continue

    const inferred = edge.source === 'name'
    const cols = edge.columns.join('_')
    findings.push({
      severity: 'high',
      kind: 'missing_fk_index',
      table: edge.from,
      columns: edge.columns,
      detail: `${edge.from}.${edge.columns.join(',')} 关联 ${edge.to}，但这列没有索引；`
        + `按 ${edge.to} 反查 ${edge.from}、以及 JOIN 到 ${edge.from} 时都可能全表扫描。`
        + (inferred ? '（这条关联是按字段名推断的）' : ''),
      // 索引名必须带完整表名：只取末段会让 orders / sales_orders 撞名
      suggestion: `CREATE INDEX idx_${edge.from}_${cols} ON ${edge.from}(${edge.columns.join(', ')});`,
    })
  }

  for (const table of tables) {
    // ---- 2. 唯一约束与普通索引重复 ----
    const uniqueCols = (table.uniques ?? []).map((u) => u.columns.join(',').toLowerCase())
    for (const idx of table.indexes ?? []) {
      const cols = idx.columns.join(',').toLowerCase()
      if (uniqueCols.includes(cols)) {
        findings.push({
          severity: 'low',
          kind: 'redundant_index',
          table: table.name,
          columns: idx.columns,
          detail: `${table.name} 上的索引 ${idx.name || idx.columns.join('+')} 与唯一约束列完全相同，`
            + '唯一约束本身已经是索引，多这一份只会拖慢写入。',
          suggestion: dropIndex(idx.name || idx.columns.join('_'), table.name),
        })
      }
    }

    // ---- 3. 低区分度列上的独立索引 ----
    //
    // 只标记"单列索引"：复合索引里带一个低区分度列是正常的
    // （比如 (user_id, status)），那样才能命中前缀，不能一刀切说坏。
    for (const idx of table.indexes ?? []) {
      if (idx.columns.length !== 1) continue
      const colName = idx.columns[0]
      const col = table.columns.find((c) => c.name.toLowerCase() === String(colName).toLowerCase())
      if (!col) continue

      const tinyInt = TINY_INT_TYPE.test(col.type)
      const boolName = BOOLEAN_LIKE.test(col.name)
      const statusName = STATUS_LIKE.test(col.name)
      if (!tinyInt && !boolName && !statusName) continue

      // 已经在检查"与外键重复"的条目就不再重复报
      if (uniqueCols.includes(String(colName).toLowerCase())) continue

      findings.push({
        severity: 'low',
        kind: 'low_selectivity_index',
        table: table.name,
        columns: [colName],
        detail: `${table.name}.${colName}（${col.type}）取值种类很少，`
          + '单独建索引的选择性通常很差，优化器多半不会用它。',
        suggestion: `考虑把它作为复合索引的后缀列：(${colName}, <高区分度列>)，`
          + `单列索引本身可以去掉（${dropIndex(idx.name || colName, table.name).replace(/;$/, '')}）`,
      })
    }
  }

  // ---- 4. 完全没有索引的大表 / 主键异常 ----
  for (const table of tables) {
    const sets = indexColumnsOf(table)
    if (sets.length === 0) {
      findings.push({
        severity: 'medium',
        kind: 'no_index',
        table: table.name,
        columns: [],
        detail: `${table.name} 没有任何主键或索引，任何条件查询都是全表扫描。`,
        suggestion: `为 ${table.name} 加一个主键；如果它本身就是纯关联表，用复合主键。`,
      })
    }
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])

  const summary = { high: 0, medium: 0, low: 0 }
  for (const f of findings) summary[f.severity] += 1

  return { findings, summary }
}

/**
 * 把分析结果渲染成模型可读的文本。
 * @param {ReturnType<typeof analyzeIndexes>} analysis
 * @param {{ title?: string }} [meta]
 */
export function renderIndexReport(analysis, meta = {}) {
  const { findings, summary } = analysis
  const head = `${meta.title ? `${meta.title} ` : ''}索引分析：${findings.length} 条线索`
    + `（严重 ${summary.high} / 一般 ${summary.medium} / 提示 ${summary.low}）`

  if (findings.length === 0) {
    return [
      head,
      '',
      '没有发现明显的索引问题。',
      '注意：这是只读 schema 的静态推断，不等于执行计划验证——真实慢查询仍要看 EXPLAIN。',
    ].join('\n')
  }

  const label = { high: '严重', medium: '一般', low: '提示' }
  const lines = [head, '']
  for (const f of findings) {
    lines.push(`[${label[f.severity]}] ${f.detail}`)
    if (f.suggestion) lines.push(`    建议：${f.suggestion}`)
  }
  lines.push('')
  lines.push('以上全部来自 CREATE TABLE 里的索引与列定义，没有查询任何数据、没有执行 EXPLAIN。')
  lines.push('结论是"值得检查的方向"，不是测出来的慢查询。')
  return lines.join('\n')
}
