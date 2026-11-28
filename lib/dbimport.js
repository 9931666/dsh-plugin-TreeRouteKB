/**
 * 数据库导入：把 SQL DDL 变成一棵可路由的"数据库地图"。
 *
 * 设计目标（这是这个功能的核心价值）：
 *   让 AI 面对一个陌生数据库时，不用靠猜表名去写 SQL，
 *   而是先读地图，知道「订单和退款怎么关联」「商品库存存在哪张表」。
 *
 * 复用现有的虚拟分区 + 分层导航模型：
 *   业务域       → 虚拟分区（partition）
 *   相关表组     → 叶子组（leaf_group）
 *   一张表       → 文件（file）
 *   表结构文本   → 文件内容，进全文索引
 *
 * 完全不执行用户 SQL，只做结构与注释的静态解析。
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { describeRoutine, describeTable, describeView, inferDomain, parseDdl } from './dbddl.js'
import { formatRowScale } from './dbconnect.js'
import { nodeTokenEst, stableId } from './partition.js'
import { openStore } from './store.js'
import { chunk, estimateTokens } from './tokenize.js'

/** 简单的稳定哈希，用于生成伪相对路径。 */
function shortHash(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 8)
}

/**
 * 把表分组为业务域。
 *
 * 不能简单用"外键连通分量"——真实业务库里所有表往往连成一张大网，
 * 结果就是"全部表挤在一个域里"，地图没有层次，路由也就失去意义。
 *
 * 这里用「枢纽表 + 星形归属」策略：
 *   1. 被引用次数多的表视为枢纽表（users / orders / products）
 *   2. 每张表归属到它能到达的第一个枢纽表
 *   3. 枢纽表自己独立成域
 *   4. 与枢纽表无关的表单独成组
 *
 * 这样电商系统会自然裂成「用户」「订单」「商品」几个域。
 */
function groupByRelations(tables) {
  const byName = new Map(tables.map((t) => [t.name, t]))
  const inDegree = new Map(tables.map((t) => [t.name, 0]))

  // 统计被引用次数
  for (const t of tables) {
    for (const fk of t.foreignKeys) {
      if (inDegree.has(fk.refTable)) {
        inDegree.set(fk.refTable, inDegree.get(fk.refTable) + 1)
      }
    }
  }

  // 枢纽表：被引用 ≥ 1 次，且自身不是纯关联表（有业务字段）
  const hubs = new Set(
    tables
      .filter((t) => (inDegree.get(t.name) ?? 0) >= 1 && t.columns.length >= 3)
      .map((t) => t.name),
  )

  // 若没有枢纽（小库），退化为按表名前缀分组
  if (hubs.size === 0) {
    const byPrefix = new Map()
    for (const t of tables) {
      const key = inferDomain(t)
      if (!byPrefix.has(key)) byPrefix.set(key, [])
      byPrefix.get(key).push(t)
    }
    return [...byPrefix.values()]
  }

  /** 每张表归属的枢纽。 */
  const owner = new Map()
  for (const t of tables) {
    if (hubs.has(t.name)) {
      owner.set(t.name, t.name)
      continue
    }
  }

  // 非枢纽表：归属到它外键指向的枢纽；没有就找指向的表所属的枢纽
  let changed = true
  let guard = 0
  while (changed && guard < 20) {
    changed = false
    guard += 1
    for (const t of tables) {
      if (owner.has(t.name)) continue
      for (const fk of t.foreignKeys) {
        const parentHub = owner.get(fk.refTable)
        if (parentHub) {
          owner.set(t.name, parentHub)
          changed = true
          break
        }
      }
    }
  }

  // 仍未归属的（孤立表）按前缀归组
  const orphans = tables.filter((t) => !owner.has(t.name))
  for (const t of orphans) {
    owner.set(t.name, `__orphan__:${inferDomain(t)}`)
  }

  // 组装结果
  const groups = new Map()
  for (const t of tables) {
    const key = owner.get(t.name)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(t)
  }

  return [...groups.values()]
}

/**
 * 为一张表生成能力标签与触发词。
 * 从表名、注释、字段注释里提取，让路由能按"我要干什么"命中。
 */
function describeDatabaseTable(table) {
  const words = new Set()

  const push = (text) => {
    if (!text) return
    for (const part of String(text).split(/[\s,，。：:；;、/]+/)) {
      const w = part.trim()
      if (w.length >= 2 && w.length <= 12) words.add(w)
    }
  }

  push(table.comment)
  push(table.name.replace(/[_-]/g, ' '))
  for (const c of table.columns) {
    push(c.comment)
  }

  const list = [...words]
  return {
    capability: list.slice(0, 6),
    triggerHint: list.slice(0, 12),
  }
}

/**
 * 导入 DDL，建立数据库地图资料库。
 *
 * @param {object} options
 * @param {string} options.sqlText DDL 文本
 * @param {string} options.dataDir 索引目录
 * @param {'mysql'|'postgres'|'auto'} [options.dialect]
 * @param {string} [options.title] 资料库标题（如数据库名）
 * @param {Map<string, number>} [options.rowEstimates] 表名 → 估算行数
 */
export async function importDdl(options) {
  const startedAt = Date.now()
  const sqlText = String(options.sqlText ?? '')
  const dataDir = options.dataDir
  const title = options.title || '数据库地图'
  const rowEstimates = options.rowEstimates ?? new Map()

  const { tables, views, routines, errors } = parseDdl(sqlText)
  if (tables.length === 0 && views.length === 0) {
    throw new Error(
      `没有解析出任何表或视图。请确认贴入的是 CREATE TABLE / CREATE VIEW 语句。${errors.length ? `错误：${errors.join('; ')}` : ''}`,
    )
  }

  // 指纹：同样的 DDL 生成同样的库 ID
  const libraryId = `db-${shortHash(sqlText).slice(0, 6)}`

  mkdirSync(dataDir, { recursive: true })
  const dbPath = join(dataDir, 'index.db')
  const store = openStore(dbPath)
  store.clear()

  const rootId = 'root'
  const groups = groupByRelations(tables)

  let chunkCount = 0

  store.transaction(() => {
    store.insertNode({
      id: rootId,
      nodeType: 'root',
      title: `${title} 根图`,
      capability: [],
      exclude: [],
      triggerHint: tables.map((t) => t.name).slice(0, 20),
      priority: 100,
      depth: 0,
      fileCount: tables.length,
      byteSizeHint: 0,
      fallback: { mode: 'flat', threshold: 0.35 },
    })

    for (const group of groups) {
      // 用主表（被引用最多的那张）来命名业务域
      const refCount = new Map()
      for (const t of group) {
        for (const fk of t.foreignKeys) {
          refCount.set(fk.refTable, (refCount.get(fk.refTable) ?? 0) + 1)
        }
      }
      const hub = [...group].sort(
        (a, b) => (refCount.get(b.name) ?? 0) - (refCount.get(a.name) ?? 0),
      )[0]

      const domainName = group.length === 1
        ? (hub.comment ? hub.comment.split(/[，,。]/)[0] : hub.name)
        : (hub.comment ? hub.comment.split(/[，,。]/)[0] : inferDomain(hub))

      const partId = stableId(libraryId, 'domain', domainName, group.map((t) => t.name).join(','))
      const partDesc = {
        capability: group.flatMap((t) => describeDatabaseTable(t).capability).slice(0, 8),
        triggerHint: group.flatMap((t) => describeDatabaseTable(t).triggerHint).slice(0, 14),
      }
      const partNode = {
        id: partId,
        parentId: rootId,
        nodeType: 'partition',
        title: domainName,
        capability: partDesc.capability,
        exclude: [],
        triggerHint: partDesc.triggerHint,
        priority: Math.min(99, 50 + group.length * 3),
        depth: 1,
        fileCount: group.length,
        byteSizeHint: 0,
        fallback: { mode: 'flat', threshold: 0.35 },
      }
      partNode.selfTokenEst = nodeTokenEst(partNode)
      store.insertNode(partNode)

      for (const table of group) {
        // 每张表直接作为一个叶子组，表名就是标题
        const leafId = stableId(libraryId, 'table', table.name)
        const desc = describeDatabaseTable(table)
        const rows = rowEstimates.get(table.name)
        const rowLabel = rows != null ? formatRowScale(rows) : null

        const leafNode = {
          id: leafId,
          parentId: partId,
          nodeType: 'leaf_group',
          title: rowLabel ? `${table.name}（${rowLabel}）` : table.name,
          capability: desc.capability.slice(0, 4),
          exclude: [],
          triggerHint: desc.triggerHint.slice(0, 8),
          priority: 50,
          depth: 2,
          fileCount: 1,
          byteSizeHint: 0,
          fallback: { mode: 'flat', threshold: 0.35 },
        }
        leafNode.selfTokenEst = nodeTokenEst(leafNode)
        store.insertNode(leafNode)

        // 表结构文本作为"文件内容"
        const text = describeTable(table, { rows, rowLabel })
        const relPath = `${table.schema ? `${table.schema}.` : ''}${table.name}.sql`
        const fileId = stableId(libraryId, 'file', relPath)
        const pieces = chunk(text)
        const tokenEst = pieces.reduce((sum, p) => sum + estimateTokens(p), 0)

        store.insertFile({
          id: fileId,
          relPath,
          absPath: relPath, // 数据库表没有物理路径，用逻辑路径代替
          kind: 'code',
          tier: 1,
          size: text.length,
          mtimeMs: Date.now(),
          contentHash: shortHash(text),
          skill: null,
          nodeId: leafId,
          tokenEst,
        })

        pieces.forEach((piece, ordinal) => {
          store.insertChunk({
            id: `${fileId}-${ordinal}`,
            fileId,
            nodeId: leafId,
            ordinal,
            title: `${table.name}${table.comment ? ` ${table.comment}` : ''}`,
            text: piece,
          })
          chunkCount += 1
        })
      }
    }

    // ---- 视图与存储过程：单独一个分区 ----
    //
    // 视图和函数不是"表"，但它们回答的是同一类问题：
    // 「这个东西是从哪些表算出来的」。放进一个独立分区，
    // 避免它们污染业务域的表分组。
    if (views.length > 0 || routines.length > 0) {
      const partId = stableId(libraryId, 'domain', '__views__')

      // 视图的触发词要写足：名称、注释、来源表都算上，
      // 否则用户问「累计消费怎么算」时命不中 v_customer_orders。
      const viewHints = views.flatMap((v) => [
        v.name,
        v.comment,
        ...(v.hints ?? []),
        ...v.sources,
        // 把视图名拆词：v_customer_orders → customer, orders
        ...v.name.replace(/^v_/, '').split('_').filter((w) => w.length >= 2),
      ]).filter(Boolean)

      const partNode = {
        id: partId,
        parentId: rootId,
        nodeType: 'partition',
        title: '视图与函数',
        capability: ['视图', '存储过程', '函数', '派生数据', '聚合', '统计'],
        exclude: [],
        triggerHint: [
          ...new Set([...viewHints, ...routines.map((r) => r.name), '视图', '统计', '汇总']),
        ].slice(0, 20),
        priority: 55,
        depth: 1,
        fileCount: views.length + routines.length,
        byteSizeHint: 0,
        fallback: { mode: 'flat', threshold: 0.35 },
      }
      partNode.selfTokenEst = nodeTokenEst(partNode)
      store.insertNode(partNode)

      const entries = [
        ...views.map((v) => ({
          name: v.name,
          text: describeView(v),
          title: v.name,
          relPath: `view_${v.name}.sql`,
          capability: [
            ...(v.hints ?? []).slice(0, 4),
            ...v.name.replace(/^v_/, '').split('_').filter((w) => w.length >= 2),
          ].slice(0, 6),
          triggerHint: [
            ...(v.hints ?? []),
            ...v.name.replace(/^v_/, '').split('_').filter((w) => w.length >= 2),
            ...v.sources,
            v.comment,
          ].filter(Boolean).slice(0, 14),
        })),
        ...routines.map((r) => ({
          name: r.name,
          text: describeRoutine(r),
          title: `routine_${r.name}`,
          relPath: `routine_${r.name}.sql`,
          capability: [r.kind === 'PROCEDURE' ? '存储过程' : '函数'],
          triggerHint: [r.name, ...r.name.replace(/^(sp|fn)_/, '').split('_').filter((w) => w.length >= 2)],
        })),
      ]

      for (const entry of entries) {
        const leafId = stableId(libraryId, 'view', entry.name)
        const leafNode = {
          id: leafId,
          parentId: partId,
          nodeType: 'leaf_group',
          title: entry.name,
          capability: entry.capability ?? [],
          exclude: [],
          triggerHint: entry.triggerHint ?? [entry.name],
          priority: 50,
          depth: 2,
          fileCount: 1,
          byteSizeHint: 0,
          fallback: { mode: 'flat', threshold: 0.35 },
        }
        leafNode.selfTokenEst = nodeTokenEst(leafNode)
        store.insertNode(leafNode)

        const fileId = stableId(libraryId, 'file', entry.relPath)
        store.insertFile({
          id: fileId,
          relPath: entry.relPath,
          absPath: entry.relPath,
          kind: 'code',
          tier: 1,
          size: entry.text.length,
          mtimeMs: Date.now(),
          contentHash: shortHash(entry.text),
          skill: null,
          nodeId: leafId,
          tokenEst: estimateTokens(entry.text),
        })
        store.insertChunk({
          id: `${fileId}-0`,
          fileId,
          nodeId: leafId,
          ordinal: 0,
          title: entry.title,
          text: entry.text,
        })
        chunkCount += 1
      }
    }
  })

  const stats = store.stats()
  store.close()

  return {
    library_id: libraryId,
    title,
    tables: tables.length,
    views: views.length,
    routines: routines.length,
    domains: groups.length + ((views.length > 0 || routines.length > 0) ? 1 : 0),
    chunks: chunkCount,
    errors,
    db_path: dbPath,
    data_dir: dataDir,
    stats,
    elapsed_ms: Date.now() - startedAt,
  }
}
