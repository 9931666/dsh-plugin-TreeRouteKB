/**
 * 关系图：把外键整理成可在两个方向上查询的索引。
 *
 * 为什么需要这一层（这是数据库地图最容易出错的地方）：
 *
 *   FTS 是单向的。`order_items` 的内容里写着 `order_id → orders(id)`，
 *   所以在 order_items 里能搜到"订单"，但在 orders 里搜不到"明细"——
 *   orders 的字段里根本没有提到 order_items。
 *
 *   结果是问「订单和订单明细怎么关联」时，路由选中 orders，
 *   再按"谁指向我"去补关联表，补进来的是 payments（它也指向 orders），
 *   order_items 反而丢了。AI 拿着这个结果会编出不存在的关联。
 *
 * 做法：建图时就把完整的外键关系算成一张表，两个方向都是直接查，
 * 不再从文本片段的片段里用正则去猜。
 */

/** 外键关系的来源：真实外键约束，还是靠命名约定推断出来的。 */
export const RELATION_SOURCE = {
  FK: 'fk',
  NAME: 'name',
}

/**
 * 由表定义推导出所有关联边。
 *
 * @param {Array<object>} tables parseDdl 的表定义
 * @param {{ inferByName?: boolean }} [options]
 * @returns {{
 *   edges: Array<{
 *     from: string, to: string, columns: string[], refColumns: string[],
 *     source: string, label: string
 *   }>,
 *   inferred: Array<object>,
 *   warnings: string[],
 * }}
 */
export function buildRelations(tables, options = {}) {
  const byName = new Map(tables.map((t) => [t.name, t]))
  const edges = []
  const seen = new Set()

  const push = (edge) => {
    // 同一对（from, columns → to）只保留一条，避免重复行把地图撑脏
    const key = `${edge.from}|${edge.columns.join(',')}|${edge.to}`
    if (seen.has(key)) return false
    seen.add(key)
    edges.push(edge)
    return true
  }

  // ---- 1. 真实外键约束 ----
  for (const table of tables) {
    for (const fk of table.foreignKeys ?? []) {
      if (!byName.has(fk.refTable)) continue
      push({
        from: table.name,
        to: fk.refTable,
        columns: fk.columns,
        refColumns: fk.refColumns ?? [],
        source: RELATION_SOURCE.FK,
        label: fk.name ?? '',
      })
    }
  }

  // ---- 2. 命名约定推断（可选）----
  //
  // 很多真实库（尤其是小团队、老系统、ORM 自动生成的库）根本没有建外键约束，
  // 但字段名是 <表名>_id。这是唯一能看出关联的线索。
  //
  // 推断必须保守：
  //   · 只认单数形式（user_id → users），不做宽松模糊匹配
  //   · 排除 create_by 这类"操作人"，它们指向用户表，但不是业务主关联
  //   · 同一张表对同一个目标只记一次
  const inferred = []
  const warnings = []
  if (options.inferByName) {
    const tableNames = new Set(tables.map((t) => t.name))
    const AUDIT_SUFFIXES = new Set([
      'created_by', 'updated_by', 'deleted_by', 'modified_by',
      'create_by', 'update_by', 'delete_by', 'modify_by',
      'owner_id', 'operator_id', 'assignee_id', 'reviewer_id', 'creator_id',
    ])

    for (const table of tables) {
      const hitTargets = new Set()
      for (const col of table.columns) {
        const colName = String(col.name).toLowerCase()

        // 自引用（parent_id）不算，那会在地图里画出环
        const m = colName.match(/^(.+)_id$/)
        if (!m) continue
        if (AUDIT_SUFFIXES.has(colName)) {
          warnings.push(`${table.name}.${colName} 看起来是操作人字段，未推断为业务关联`)
          continue
        }

        const target = resolveTarget(m[1], tableNames)
        if (!target || target === table.name) continue
        if (hitTargets.has(target)) continue
        hitTargets.add(target)

        const targetTable = byName.get(target)
        const refCol = targetTable?.primaryKey?.[0] ?? 'id'

        push({
          from: table.name,
          to: target,
          columns: [col.name],
          refColumns: [refCol],
          source: RELATION_SOURCE.NAME,
          label: '',
        })
        inferred.push({ from: table.name, column: col.name, to: target })
      }
    }
  }

  return { edges, inferred, warnings }
}

/**
 * 把 `user` 解析成它最可能指向的表名：users / user / t_user / user_info。
 * 只做确定性写法，不做编辑距离之类的模糊匹配——猜错比不猜更糟。
 *
 * 特殊规则：带前缀的表名（sales_orders）优先看最后一段（orders）。
 * 真实库里 `<模块>_<实体>` 的命名很常见，只看全名永远连不上。
 */
function resolveTarget(base, tableNames) {
  const candidates = [
    `${base}s`,
    base,
    `${base}es`,
    `t_${base}`,
    `${base}_info`,
    `${base}_main`,
    `${base}_table`,
  ]
  // y → ies 复数列（category → categories）
  if (base.endsWith('y')) candidates.push(`${base.slice(0, -1)}ies`)
  for (const c of candidates) {
    if (tableNames.has(c)) return c
  }

  // 前缀表名：sales_orders 里的 order_id → orders。
  // 注意这里要重新走一遍复数化：`order` → `orders` 是一次新的解析，
  // 只是剥掉前缀后再试，不能直接拿 `order` 去比对。
  if (base.includes('_')) {
    const last = base.split('_').pop()
    if (last && last !== base) return resolveTarget(last, tableNames)
  }
  return null
}

/** 一个关系索引：两个方向都是 O(1) 查表。 */
export class RelationIndex {
  /** @param {ReturnType<typeof buildRelations>} relations */
  constructor(relations) {
    this.edges = relations.edges ?? []
    /** from → 出边 */
    this.outgoing = new Map()
    /** to → 入边（谁指着我） */
    this.incoming = new Map()

    for (const edge of this.edges) {
      if (!this.outgoing.has(edge.from)) this.outgoing.set(edge.from, [])
      this.outgoing.get(edge.from).push(edge)
      if (!this.incoming.has(edge.to)) this.incoming.set(edge.to, [])
      this.incoming.get(edge.to).push(edge)
    }
  }

  /** 这张表指向谁。 */
  references(table) {
    return this.outgoing.get(table) ?? []
  }

  /** 谁指向这张表。 */
  referencedBy(table) {
    return this.incoming.get(table) ?? []
  }

  /** 两表之间是否直接相连（任一方向）。 */
  between(a, b) {
    const out = this.references(a).find((e) => e.to === b)
    if (out) return { ...out, direction: 'out' }
    const inc = this.references(b).find((e) => e.to === a)
    if (inc) return { ...inc, direction: 'in' }
    return null
  }

  /**
   * 表集合内部的一条最短连接路径（广度优先）。
   *
   * 用途：问「A 和 B 怎么关联」而两者不相邻时（A → M ← B 这种），
   * 直接给出中间表，而不是让 AI 自己从一堆片段里拼。
   *
   * 路径只在给定表集合内走，不会绕到集合外的表上。
   *
   * @param {string} from
   * @param {string} to
   * @param {Set<string>|string[]} [allowed] 允许经过的表
   * @param {{ maxHops?: number }} [options]
   * @returns {{
   *   tables: string[],
   *   edges: Array<{ from: string, to: string, columns: string[], refColumns: string[], dir: 'in'|'out' }>,
   * }|null}
   */
  path(from, to, allowed, options = {}) {
    if (from === to) return { tables: [from], edges: [] }
    const maxHops = options.maxHops ?? 3
    const limit = allowed ? new Set(allowed) : null
    const ok = (t) => !limit || limit.has(t)

    /** @type {Map<string, {prev: string|null, edge: object|null, dir: 'in'|'out'|null}>} */
    const seen = new Map([[from, { prev: null, edge: null, dir: null }]])
    let frontier = [from]

    for (let hop = 0; hop < maxHops && frontier.length > 0; hop += 1) {
      const next = []
      for (const table of frontier) {
        // 无向遍历：出边与入边都可以走，但方向要记住给渲染用
        const steps = [
          ...this.references(table).map((e) => ({ table: e.to, edge: e, dir: 'out' })),
          ...this.referencedBy(table).map((e) => ({ table: e.from, edge: e, dir: 'in' })),
        ]
        for (const step of steps) {
          if (seen.has(step.table)) continue
          if (!ok(step.table)) continue
          seen.set(step.table, { prev: table, edge: step.edge, dir: step.dir })
          if (step.table === to) return materialise(seen, from, to)
          next.push(step.table)
        }
      }
      frontier = next
    }
    return null
  }
}

function materialise(seen, from, to) {
  const chain = []
  let cur = to
  while (cur && cur !== from) {
    const step = seen.get(cur)
    if (!step) return null
    chain.unshift({ table: cur, node: step })
    cur = step.prev
  }
  return {
    tables: [from, ...chain.map((c) => c.table)],
    // 只返回边本身，并带上从起点看过去的走向（out = 顺着边走，in = 逆着走）
    edges: chain.map((c) => ({ ...c.node.edge, dir: c.node.dir })),
  }
}

/**
 * 把一条连接路径渲染成一句话。
 *
 * 输出的每个箭头都直接来自外键定义，不做语义发挥——
 * AI 拿这句话去写 JOIN 时不会因为措辞而猜错方向。
 *
 * @param {{ tables: string[], edges: object[] }} path
 */
export function describePath(path) {
  if (!path || path.tables.length === 0) return ''
  if (path.tables.length === 1) return path.tables[0]

  const parts = [path.tables[0]]
  for (const step of path.edges) {
    const edge = step
    if (edge.dir === 'in') {
      // 方向是"对方指着我"，翻成"我 ← 对方"
      parts.push(`←${edge.from}(${edge.columns.join(',')})`)
    } else {
      parts.push(`→${edge.to}.${edge.columns.join(',')}`)
    }
  }
  return parts.join(' ')
}

/** 统计每张表被引用的次数，用于判断枢纽表。 */
export function referenceCounts(edges) {
  const counts = new Map()
  for (const edge of edges) {
    counts.set(edge.to, (counts.get(edge.to) ?? 0) + 1)
  }
  return counts
}
