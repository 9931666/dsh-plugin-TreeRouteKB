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

import { describeRoutine, describeTable, describeView, inferDomain, parseCreateViewFromDefinition, parseDdl } from './dbddl.js'
import { formatRowScale } from './dbconnect.js'
import { analyzeIndexes } from './dbindex.js'
import { zhAliasesOf, zhAliasesOfTable } from './terms.js'
import { nodeTokenEst, stableId } from './partition.js'
import { buildRelations, referenceCounts } from './relation.js'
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
function groupByRelations(tables, edges) {
  const inDegree = referenceCounts(edges)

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
  const hubOf = new Map()
  for (const edge of edges) {
    if (!hubOf.has(edge.from)) hubOf.set(edge.from, [])
    hubOf.get(edge.from).push(edge.to)
  }

  let changed = true
  let guard = 0
  while (changed && guard < 20) {
    changed = false
    guard += 1
    for (const t of tables) {
      if (owner.has(t.name)) continue
      for (const target of hubOf.get(t.name) ?? []) {
        const parentHub = owner.get(target)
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
 * 与某张表直接相连的表名（两个方向都算）。
 *
 * 用途：把这几个表名喂给能力标签生成，让「订单里买了什么商品」
 * 能在 orders 这一侧就命中 order_items（不存在外键约束时尤其重要）。
 */
function relatedTextsOf(table, group, edges) {
  const texts = []
  for (const edge of edges) {
    if (edge.from === table.name) texts.push(edge.to)
    else if (edge.to === table.name) texts.push(edge.from)
  }
  return { texts, names: texts }
}

/**
 * 相邻表及其关联列：`order_items ← order_id`。
 *
 * 只写"从这张表还能走到哪"，不展开对方内容——
 * 这一行是为了让 AI 知道下一步该看哪张表，不是替代那张表本身的档案。
 */
function neighbourLabels(table, edges) {
  const labels = new Map()
  for (const edge of edges) {
    if (edge.from === table.name) {
      if (!labels.has(edge.to)) labels.set(edge.to, { via: [], dir: 'out' })
      labels.get(edge.to).via.push(edge.columns.join(','))
    } else if (edge.to === table.name) {
      if (!labels.has(edge.from)) labels.set(edge.from, { via: [], dir: 'in' })
      labels.get(edge.from).via.push(edge.columns.join(','))
    }
  }
  return labels
}

/**
 * 为一张表生成能力标签与触发词。
 * 从表名、注释、字段注释里提取，让路由能按"我要干什么"命中。
 *
 * @param {object} table 解析出的表定义
 * @param {{ texts?: string[], names?: string[] }} [extra] 关联进来的表名（含反向关联）
 */
function describeDatabaseTable(table, extra = {}) {
  const words = new Set()
  // 关联语义单独收集，优先级最高——它们回答"这张表跟哪些业务对象有关"
  const relationWords = new Set()

  const push = (text) => {
    if (!text) return
    for (const part of String(text).split(/[\s,，。：:；;、/]+/)) {
      const w = part.trim()
      if (w.length >= 2 && w.length <= 12) words.add(w)
    }
  }

  push(table.comment)
  push(table.name.replace(/[_-]/g, ' '))

  // 字段注释是"这张表能干什么"的重要来源，
  // 尤其是外键字段的注释（如「所属订单」「购买商品」）。
  for (const c of table.columns) {
    push(c.comment)
    push(c.name.replace(/[_-]/g, ' '))
  }

  // 外键指向的表名也是线索：「order_lines 指向 products」
  // 说明这张表跟商品有关，用户问「买了什么商品」时应能命中。
  for (const fk of table.foreignKeys) {
    push(fk.refTable)
    for (const w of zhAliasesOf(fk.refTable)) relationWords.add(w)
  }

  // 推断出来的关联（命名约定）同样要吃进来，
  // 否则没有外键约束的真实库里，中文问法一条都命中不了。
  for (const text of extra.texts ?? []) {
    push(text)
    for (const w of zhAliasesOf(text)) relationWords.add(w)
  }

  // 表名与字段名本身的中文说法：走统一的词表，
  // 不再在这里维护第二份规则（两处规则一定会漂移）。
  for (const w of zhAliasesOfTable(table, 16)) relationWords.add(w)

  // 能力标签：关联语义优先，其次才是普通词
  const list = [...words]
  const relationList = [...relationWords]
  return {
    capability: [...relationList, ...list].slice(0, 8),
    triggerHint: [...relationList, ...list].slice(0, 16),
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
 * @param {boolean} [options.inferRelations] 是否按命名约定推断隐式关联，默认 true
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

  // 用数据库里读到的**真实视图定义**补全 mysqldump 的占位定义。
  //
  // mysqldump 导出视图时只写 `SELECT 1 AS id, 1 AS name`，没有 FROM，
  // 于是"这个视图从哪些表来"完全丢失。直连时我们额外查了
  // information_schema.views.view_definition，在这里把它解析回来，
  // 补上来源表与语义线索（SUM/COUNT/GROUP BY 这些）。
  if (options.viewDefinitions instanceof Map) {
    for (const view of views) {
      const definition = options.viewDefinitions.get(view.name)
      if (!definition) continue
      try {
        const reparsed = parseCreateViewFromDefinition(view.name, definition)
        if (reparsed.sources?.length) view.sources = reparsed.sources
        if (reparsed.hints?.length) view.hints = reparsed.hints
        view.definitionAvailable = true
      } catch {
        // 单条解析失败不影响其它视图
      }
    }
  }

  // 关联边必须先算出来：分组、能力标签、索引文本三处都要用，
  // 而且用户指定的外键数量和实际情况要能对上（真实库里大量无约束的关联）。
  const inferRelations = options.inferRelations ?? true
  const relations = buildRelations(tables, { inferByName: inferRelations })
  const { edges } = relations

  // 索引与慢查询线索：纯静态推断，建图时顺手算好存起来，
  // 这样 trkb_db_analyze 不用重新解析 DDL，也不碰数据库。
  const analysis = analyzeIndexes(tables, edges, { dialect: options.dialect })

  // 每张表"被谁引用"，用于在索引文本里补出反向关联
  const referencedByTable = new Map()
  for (const edge of edges) {
    if (!referencedByTable.has(edge.to)) referencedByTable.set(edge.to, [])
    referencedByTable.get(edge.to).push(edge)
  }

  // 指纹：同样的 DDL 生成同样的库 ID
  const libraryId = `db-${shortHash(sqlText).slice(0, 6)}`

  mkdirSync(dataDir, { recursive: true })
  const dbPath = join(dataDir, 'index.db')
  const store = openStore(dbPath)
  store.clear()

  const rootId = 'root'
  const groups = groupByRelations(tables, edges)

  let chunkCount = 0

  store.transaction(() => {
    // 关联边落库，两个方向都能直接查
    for (const edge of edges) store.insertRelation(edge)

    // 分析结果与建图元信息存进 meta，供 trkb_db_analyze / 面板读取
    store.setMeta('analysis.json', JSON.stringify(analysis))
    store.setMeta('build.json', JSON.stringify({
      title,
      tables: tables.length,
      views: views.length,
      routines: routines.length,
      relations: { total: edges.length, inferred: relations.inferred.length },
      built_at: new Date().toISOString(),
    }))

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

    // ---- 多 schema：中间插一层 ----
    //
    // 单 schema 的库（多数中小项目）保持"根 → 业务域 → 表"两层，
    // 不额外加层避免路由变深。
    // 多 schema（大型系统、PG 常见）时，"根 → schema → 业务域 → 表"，
    // 这样 AI 能先按 schema 收窄，而不是一上来面对几十个业务域。
    const schemaMap = new Map()
    for (const group of groups) {
      for (const t of group) {
        if (t.schema) schemaMap.set(t.schema, (schemaMap.get(t.schema) ?? 0) + 1)
      }
    }

    /** schema 名 → 节点 ID */
    const schemaNodes = new Map()

    if (schemaMap.size > 1) {
      // 按表数量排序，大的在前
      const ordered = [...schemaMap.entries()].sort((a, b) => b[1] - a[1])
      for (const [schemaName, tableCount] of ordered) {
        const schemaId = stableId(libraryId, 'schema', schemaName)
        // schema 的能力标签用该 schema 下的表名汇总
        const schemaTables = tables.filter((t) => t.schema === schemaName)
        const hints = schemaTables.flatMap((t) => [
          t.name,
          t.comment?.split(/[，,。]/)[0],
        ]).filter(Boolean).slice(0, 16)

        const schemaNode = {
          id: schemaId,
          parentId: rootId,
          nodeType: 'partition',
          title: schemaName,
          capability: [`schema ${schemaName}`, ...hints.slice(0, 4)],
          exclude: [],
          triggerHint: hints,
          priority: Math.min(99, 60 + tableCount),
          depth: 1,
          fileCount: tableCount,
          byteSizeHint: 0,
          fallback: { mode: 'flat', threshold: 0.35 },
        }
        schemaNode.selfTokenEst = nodeTokenEst(schemaNode)
        store.insertNode(schemaNode)
        schemaNodes.set(schemaName, schemaId)
      }
    }

    for (const group of groups) {
      // 用主表（被引用最多的那张）来命名业务域
      const refCount = referenceCounts(edges)
      const hub = [...group].sort(
        (a, b) => (refCount.get(b.name) ?? 0) - (refCount.get(a.name) ?? 0),
      )[0]

      const domainName = group.length === 1
        ? (hub.comment ? hub.comment.split(/[，,。]/)[0] : hub.name)
        : (hub.comment ? hub.comment.split(/[，,。]/)[0] : inferDomain(hub))

      // 多 schema 时，分区挂到对应的 schema 节点下
      const groupSchema = hub.schema ?? null
      const parentNodeId = (groupSchema && schemaNodes.has(groupSchema))
        ? schemaNodes.get(groupSchema)
        : rootId

      const partId = stableId(libraryId, 'domain', domainName, group.map((t) => t.name).join(','))
      const partDesc = {
        capability: group.flatMap((t) => describeDatabaseTable(t, relatedTextsOf(t, group, edges)).capability).slice(0, 8),
        triggerHint: group.flatMap((t) => describeDatabaseTable(t, relatedTextsOf(t, group, edges)).triggerHint).slice(0, 14),
      }
      const partNode = {
        id: partId,
        parentId: parentNodeId,
        nodeType: 'partition',
        title: domainName,
        capability: partDesc.capability,
        exclude: [],
        triggerHint: partDesc.triggerHint,
        priority: Math.min(99, 50 + group.length * 3),
        depth: groupSchema ? 2 : 1,
        fileCount: group.length,
        byteSizeHint: 0,
        fallback: { mode: 'flat', threshold: 0.35 },
      }
      partNode.selfTokenEst = nodeTokenEst(partNode)
      store.insertNode(partNode)

      for (const table of group) {
        // 每张表直接作为一个叶子组，表名就是标题
        const leafId = stableId(libraryId, 'table', table.name)
        const desc = describeDatabaseTable(table, relatedTextsOf(table, group, edges))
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

        // 表结构文本作为"文件内容"。
        //
        // 额外带上反向关联（谁引用了我）——这不只是给人看的：
        // FTS 是单向的，orders 的字段里没有 order_items，
        // 不把反向关联写进文本，在 orders 里永远搜不到「明细」。
        const text = describeTable(table, {
          rows,
          rowLabel,
          aliases: zhAliasesOfTable(table),
          referencedBy: referencedByTable.get(table.name) ?? [],
          neighbours: neighbourLabels(table, edges),
        })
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
        // 把视图名拆词：v_daily_sales → daily, sales
        ...v.name.replace(/^v_/, '').split('_').filter((w) => w.length >= 2),
      ]).filter(Boolean)

      // 视图的"翻译"：把英文视图名映射到用户可能问的中文场景。
      // 例：v_daily_sales 含有 daily + sales → 用户会问「每天销售额」
      //
      // 统一走 terms.js 的词表，不再在这里手写第三份同义词。
      const viewZh = new Map()
      for (const v of views) viewZh.set(v.name, zhAliasesOf(v.name))
      const viewSynonyms = [...new Set([...viewZh.values()].flat())]

      const partNode = {
        id: partId,
        parentId: rootId,
        nodeType: 'partition',
        title: '视图与函数',
        capability: ['视图', '存储过程', '函数', '派生数据', '聚合', '统计'],
        exclude: [],
        triggerHint: [
          ...new Set([
            ...viewHints,
            ...viewSynonyms,
            ...routines.map((r) => r.name),
            '视图', '统计', '汇总', '报表',
          ]),
        ].slice(0, 24),
        priority: 55,
        depth: 1,
        fileCount: views.length + routines.length,
        byteSizeHint: 0,
        fallback: { mode: 'flat', threshold: 0.35 },
      }
      partNode.selfTokenEst = nodeTokenEst(partNode)
      store.insertNode(partNode)

      const entries = [
        ...views.map((v) => {
          // 每个视图自己的中文场景词（来自统一词表）
          const syn = viewZh.get(v.name) ?? []
          // 中文说法要一起进索引文本，否则标签选对了分区却召回不到内容
          const text = describeView({ ...v, aliases: syn })

          return {
            name: v.name,
            text,
            title: v.name,
            relPath: `view_${v.name}.sql`,
            capability: [
              ...syn,
              ...(v.hints ?? []),
            ].slice(0, 6),
            triggerHint: [
              ...syn,
              ...(v.hints ?? []),
              ...v.name.replace(/^v_/, '').split('_').filter((w) => w.length >= 2),
              ...v.sources,
              v.comment,
            ].filter(Boolean).slice(0, 16),
          }
        }),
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
    // 关联统计：让用户/模型看到"这张地图到底连起来没有"。
    // relation 为 0 时地图就只是表清单，这个数字是最重要的健康指标。
    relations: {
      total: edges.length,
      foreign_keys: edges.filter((e) => e.source === 'fk').length,
      inferred: edges.filter((e) => e.source === 'name').length,
      isolated_tables: tables.filter((t) => !edges.some((e) => e.from === t.name || e.to === t.name)).map((t) => t.name),
      inferred_samples: relations.inferred.slice(0, 10),
    },
    index_analysis: analysis.summary,
    elapsed_ms: Date.now() - startedAt,
  }
}
