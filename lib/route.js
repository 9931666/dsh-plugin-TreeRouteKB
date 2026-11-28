/**
 * DerefTree 路由引擎：从根图逐层解引用，收窄候选，最后在叶子做局部召回。
 *
 * 每一次选择都产出审计记录（候选集 / 选择 / 理由 / 置信度），
 * 这是产品"资料选择透明"卖点的实现。
 *
 * 打分依据：FTS 在该子树内的实际命中。路由判断与最终召回能力对齐——
 * 子树里真能检索到相关内容，才会被选中，而不是靠脆弱的字符串比对。
 */
import { describePath, RelationIndex } from './relation.js'
import { zhAliasesOf } from './terms.js'
import { estimateTokens, tokenize } from './tokenize.js'

/**
 * 把节点渲染成给"决策"看的紧凑文本，并统计 token。
 *
 * 分层配额（v0-SCOPE 六）：
 *   根层与中间层只放"入口级"信息：标题 + 少量能力标签，
 *   绝不塞入案例、论证、长摘要 —— 这是路由能省 token 的前提。
 * @param {any} node
 * @param {{ full?: boolean }} [options] full=true 时展开更多标签（叶子层用）
 */
export function renderNode(node, options = {}) {
  const full = options.full ?? false
  const capLimit = full ? 6 : 3
  const hintLimit = full ? 8 : 3

  const parts = [node.title]
  if (node.fileCount) parts.push(`${node.fileCount} 个文件`)
  if (node.capability?.length) {
    parts.push(`能力: ${node.capability.slice(0, capLimit).join('、')}`)
  }
  if (full && node.triggerHint?.length) {
    parts.push(`触发: ${node.triggerHint.slice(0, hintLimit).join('、')}`)
  }
  if (full && node.exclude?.length) {
    parts.push(`不适合: ${node.exclude.join('、')}`)
  }
  const text = parts.join(' | ')
  return { text, tokens: estimateTokens(text) }
}

/** 收集某节点及其全部后代的 id。 */
export function collectDescendants(store, nodeId) {
  const out = []
  const queue = [nodeId]
  const seen = new Set()
  while (queue.length > 0) {
    const id = queue.shift()
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    for (const child of store.childrenOf(id)) queue.push(child.id)
  }
  return out
}

/**
 * 计算节点标签与查询的匹配情况。
 *
 * 返回两个数：
 *   score  —— 最佳单标签的匹配质量（0~1），决定"这个分区是不是干这事的"
 *   count  —— 命中的不同标签个数，用于在 score 相同时区分
 *
 * 为什么要两个：实测「订单里买了哪些商品」时，orders 和 order_lines
 * 都完美命中"订单"（score 都是 1），但 order_lines 还命中"商品""产品""明细"。
 * 只看 score 分不出来，必须看命中的丰富程度。
 *
 * @returns {{ score: number, count: number }}
 */
function tagMatchScore(node, queryTokens) {
  const qSet = new Set(queryTokens)
  if (qSet.size === 0) return { score: 0, count: 0 }

  const tags = [...(node.capability ?? []), ...(node.triggerHint ?? [])]
  if (tags.length === 0) return { score: 0, count: 0 }

  let best = 0
  const matchedTags = new Set()

  for (const tag of tags) {
    const tagTokens = tokenize(tag)
    if (tagTokens.length === 0) continue

    const hit = tagTokens.filter((t) => qSet.has(t)).length
    if (hit === 0) continue

    matchedTags.add(tag)

    // 质量 = 命中比例 × 完全命中加成 × 短标签锋利度
    const ratio = hit / tagTokens.length
    const exactBonus = ratio === 1 ? 1 : ratio
    const crisp = tagTokens.length <= 2 ? 1 : 0.85

    const score = exactBonus * crisp
    if (score > best) best = score
  }

  return { score: Math.min(1, best), count: matchedTags.size }
}

/**
 * 英文标识符 → 中文概念的常见映射。
 *
 * 用来跨越「表名是 products、用户问的是商品」这种鸿沟。
 * 统一从 terms.js 取词表：建库侧写进索引文本、查询侧扩展检索式，
 * 两边必须是同一份规则，否则会出现"路由选对了但召回是空的"。
 */
function bridgeTerms(text) {
  if (!text) return text
  const extra = []
  // 把查询里出现的英文标识符翻成中文（问 "orders 表" 时补上「订单」）
  for (const word of String(text).split(/[^\p{L}\p{N}_]+/u)) {
    if (word.length < 2) continue
    for (const zh of zhAliasesOf(word)) extra.push(zh)
  }
  if (extra.length === 0) return text
  return `${text}\n相关说法：${[...new Set(extra)].join('、')}`
}

/**
 * 用 FTS 实测每个候选子树内的相关性，并结合节点标签匹配度。
 *
 * @returns {Array<{ node: any, hits: number, bestScore: number, tagScore: number, combined: number, matched: string[] }>}
 */
function scoreChildren(store, children, question) {
  const queryTokens = tokenize(question)
  const scored = []
  for (const node of children) {
    const subtreeIds = collectDescendants(store, node.id)
    // 中英桥接：把查询也扩出英文概念，让「商品」能命中 products
    const bridged = bridgeTerms(question)
    const { rows } = store.search(bridged, { nodeIds: subtreeIds, limit: 20 })
    const plain = bridged === question
      ? { rows }
      : store.search(question, { nodeIds: subtreeIds, limit: 20 })

    // 合并两路的命中（去重）
    const seen = new Set(rows.map((r) => r.chunk_id))
    for (const r of plain.rows) {
      if (!seen.has(r.chunk_id)) { rows.push(r); seen.add(r.chunk_id) }
    }

    const bestScore = rows.length > 0 ? Math.abs(Number(rows[0].score)) : 0
    const tag = tagMatchScore(node, queryTokens)

    // 综合分：
    //   hitPart  衡量"这个子树里能捞出多少东西"
    //   tag.score 衡量"这个分区的职责是否就是用户问的事"
    //   tag.count 衡量"命中面有多宽"（同分时用）
    const hitPart = Math.min(1, Math.log1p(rows.length) / 3)
    // 命中标签越多，越说明这个分区覆盖了查询的多个方面
    const breadthBonus = Math.min(0.25, tag.count * 0.05)
    const combined = hitPart * 0.4 + tag.score * 0.55 + breadthBonus

    scored.push({
      node,
      hits: rows.length,
      bestScore,
      tagScore: tag.score,
      tagCount: tag.count,
      combined,
      matched: rows.slice(0, 3).map((r) => r.rel_path),
    })
  }
  return scored
}

/**
 * 路由查询。
 * @param {import('./store.js').Store} store
 * @param {string} question
 * @param {{ maxDepth?: number, limit?: number }} [options]
 */
export function routeQuery(store, question, options = {}) {
  const limit = options.limit ?? 8
  const startedAt = Date.now()
  let tokensUsed = 0
  const navigation = []

  const root = store.rootNode()
  if (!root) throw new Error('库中没有根图，请先执行 trkb_init')

  const rootChildren = store.childrenOf(root.id)
  if (rootChildren.length === 0) {
    return {
      mode: 'route', path: [], navigation: [], hits: [], links: [], tokens_used: 0,
      fallback: { reason: '根图没有子分区', mode: 'flat' },
      elapsed_ms: Date.now() - startedAt,
    }
  }

  // 第 0 层：读根图（根节点摘要 + 一级候选入口）
  tokensUsed += renderNode(root).tokens
  for (const child of rootChildren) tokensUsed += renderNode(child).tokens

  let candidates = rootChildren
  let level = 1
  const maxDepth = options.maxDepth ?? 4
  let lockedId = null

  while (candidates.length > 0 && level <= maxDepth) {
    const scored = scoreChildren(store, candidates, question)
    // 候选有效条件：子树内检索有命中，**或**节点标签直接命中查询。
    // 后者让小而精准的分区（例如「视图与函数」）不会被大分区淹没。
    const viable = scored.filter((s) => s.hits > 0 || s.tagScore > 0)
    const totalCombined = viable.reduce((sum, s) => sum + s.combined, 0)

    if (viable.length === 0) {
      navigation.push({
        level,
        candidates: scored.slice(0, 8).map((s) => ({ title: s.node.title, hits: 0, matched: [] })),
        chosen: null, chosen_id: null, confidence: 0,
        reason: '本级所有候选子树内都检索不到相关内容',
      })
      return {
        mode: 'route', path: navigation.filter((n) => n.chosen_id).map((n) => n.chosen_id),
        navigation, hits: [], links: [], tokens_used: tokensUsed,
        fallback: { reason: '路由逐层无命中', mode: 'flat' },
        elapsed_ms: Date.now() - startedAt,
      }
    }

    viable.sort((a, b) =>
      b.combined - a.combined
      || b.tagCount - a.tagCount
      || b.hits - a.hits
      || b.node.priority - a.node.priority)
    const best = viable[0]
    const confidence = totalCombined > 0 ? best.combined / totalCombined : 0

    // 说得清"为什么选它"：命中数 + 标签匹配
    const reasons = []
    if (best.hits > 0) reasons.push(`子树内检索命中 ${best.hits} 条${best.matched.length ? `，如 ${best.matched[0]}` : ''}`)
    if (best.tagScore > 0) reasons.push('分区标签直接匹配查询')

    navigation.push({
      level,
      candidates: scored.slice(0, 8).map((s) => ({
        title: s.node.title, hits: s.hits,
        score: Number(s.bestScore.toFixed(3)), matched: s.matched,
        tagMatch: Number(s.tagScore.toFixed(2)),
      })),
      chosen: best.node.title,
      chosen_id: best.node.id,
      confidence: Number(confidence.toFixed(3)),
      reason: reasons.join('；'),
    })

    lockedId = best.node.id
    tokensUsed += renderNode(best.node).tokens

    const children = store.childrenOf(best.node.id)

    if (children.length === 0) {
      // 到达叶子组，做局部召回。
      //
      // 注意：这里必须与扁平模式使用同一个 limit，否则对照实验的口径不一致，
      // 会造出"路由更省"的假象（详见 EXPERIMENT-LOG.md 第二节）。
      //
      // 中英桥接在这里也要生效：用户问「买了哪些商品」，表里写的是 product_id，
      // 只有把查询扩出「商品/产品」相关概念，才可能命中 order_lines。
      const bridged = bridgeTerms(question)
      const { rows } = store.search(bridged, { nodeIds: [best.node.id], limit })
      const hits = rows.map(mapHit)

      // 桥接没命中时，再用原查询兜一次
      if (hits.length === 0 && bridged !== question) {
        const fallbackRows = store.search(question, { nodeIds: [best.node.id], limit })
        hits.push(...fallbackRows.rows.map(mapHit))
      }

      tokensUsed += hits.reduce((s, h) => s + estimateTokens(h.snippet), 0)

      // 关联扩展：数据库地图里，被问「A 和 B 怎么关联」时，
      // 只返回 A 不够，还要带上 A 指向的 B。这里补一条相关信息。
      const related = collectRelated(store, hits, question)
      for (const r of related) {
        if (hits.some((h) => h.path === r.path)) continue
        hits.push(r)
        tokensUsed += estimateTokens(r.snippet)
        if (hits.length >= limit) break
      }

      // 多张表命中时，直接把"它们怎么连"算出来。
      // AI 最需要的不是一堆表档案，而是能照着写 JOIN 的那条链。
      const links = describeLinks(store, hits)

      return {
        mode: 'route',
        path: navigation.filter((n) => n.chosen_id).map((n) => n.chosen_id),
        navigation, hits, links, tokens_used: tokensUsed, fallback: null,
        elapsed_ms: Date.now() - startedAt,
      }
    }

    // 读下一层的候选入口（紧凑渲染，只放标题与少量标签）
    const nextCandidates = children
    for (const child of nextCandidates) tokensUsed += renderNode(child).tokens

    candidates = nextCandidates
    level += 1
  }

  // 深度用尽仍在中间层 → 在已锁定的子树内召回
  const lockedIds = lockedId ? collectDescendants(store, lockedId) : []
  const { rows } = store.search(question, { nodeIds: lockedIds, limit })
  const hits = rows.map(mapHit)
  tokensUsed += hits.reduce((s, h) => s + estimateTokens(h.snippet), 0)
  return {
    mode: 'route',
    path: navigation.filter((n) => n.chosen_id).map((n) => n.chosen_id),
    navigation, hits, links: describeLinks(store, hits), tokens_used: tokensUsed,
    fallback: { reason: '达到最大路由深度，在已锁定子树内召回', mode: 'scoped_flat' },
    elapsed_ms: Date.now() - startedAt,
  }
}

/**
 * 把 bm25 分数收敛成一个安全的数字。
 *
 * 踩过的坑：bm25 返回的是**负数**（越负越相关），
 * 像 -0.0000016 这种很小的分数经 toFixed(4) 会变成 "-0.0000"，
 * 再 Number() 回来就是 **-0**。JSON 序列化会把它写成 0，
 * 于是"负零"这个符号值在往返中丢失，宿主的无损校验直接拒绝整个结果，
 * 报 `value is not lossless JSON`——一个看不出病因的错误。
 *
 * 这里用 `+ 0` 把 -0 归一成 0，同时挡住 NaN / Infinity。
 */
function safeScore(value) {
  const n = Number(Number(value).toFixed(4))
  if (!Number.isFinite(n)) return 0
  return n + 0
}

function mapHit(row) {
  return {
    path: row.rel_path,
    abs_path: row.abs_path,
    kind: row.kind,
    skill: row.skill ?? null,
    snippet: row.text.slice(0, 500),
    score: safeScore(row.score),
    chunk_ordinal: row.ordinal,
  }
}

/**
 * 把命中表之间的连接关系算成"可以直接照着写 JOIN"的链路。
 *
 * 只输出经关系表验证过的路径，每个箭头都来自真实外键（或标注为推断的关联），
 * 不做语义发挥——AI 照着这句话写 JOIN 不会因为措辞而猜错方向。
 *
 * @param {import('./store.js').Store} store
 * @param {Array<{ path: string }>} hits
 * @returns {Array<{ from: string, to: string, hops: number, detail: string }>}
 */
function describeLinks(store, hits) {
  const tables = [...new Set(
    hits.map((h) => String(h.path).replace(/\.sql$/, '').split('.').pop()).filter(Boolean),
  )]
  if (tables.length < 2) return []

  const relIndex = new RelationIndex({ edges: store.allRelations() })
  const allowed = new Set(store.tableNames())
  const out = []

  for (let i = 0; i < tables.length; i += 1) {
    for (let j = i + 1; j < tables.length; j += 1) {
      const a = tables[i]
      const b = tables[j]
      const path = relIndex.path(a, b, allowed, { maxHops: 3 })
      if (!path) continue

      // 同一张表在路径里出现两次，说明这条链在绕圈（A → B → A → C），
      // 对"怎么 JOIN"没有指导意义，宁可不说。
      if (new Set(path.tables).size !== path.tables.length) continue

      out.push({
        from: a,
        to: b,
        hops: path.edges.length,
        detail: describePath(path),
      })
    }
  }
  // 直连的排前面：AI 最需要的就是"这两张表直接怎么连"
  return out.sort((x, y) => x.hops - y.hops).slice(0, 6)
}

/**
 * 关联扩展：为一组命中补充"与它相关"的其他条目。
 *
 * 场景：用户问「订单和订单明细怎么关联」，路由可能只选中了 orders。
 * 真正的问题是两张表怎么连，所以要把 order_items 也带出来。
 *
 * 做法改过一次，值得记下来：
 *   最初是在命中的文本里用正则抓 `→ xxx`，再去全库搜回来。
 *   这个办法有两个致命缺陷：
 *     · FTS 是单向的。orders 的文本里没有 order_items，
 *       所以"谁指向我"这一半永远补不上——而那恰恰是明细表、子表的位置。
 *     · 靠文本里的箭头符号判断结构关系，等于把结构信息降级成文本再来猜。
 *
 *   现在改为查建图时落库的 relations 表：两个方向都是直接查表，
 *   并且带出正向 / 反向关联与多跳路径。
 *
 * @returns {Array<object>} 相关条目的命中结构（额外带 relation 字段说明凭什么带进来）
 */
function collectRelated(store, hits, question) {
  const out = []
  if (hits.length === 0) return out

  const selfTables = new Set()
  for (const hit of hits) {
    const base = hit.path.replace(/\.sql$/, '').split('.').pop()
    if (base) selfTables.add(base)
  }
  if (selfTables.size === 0) return out

  const allTables = store.tableNames()
  const qTokens = new Set(tokenize(question))

  /**
   * 待补的候选：表名 → { reason, weight }。
   *
   * 权重决定排序。要紧的是"失败要明显"：
   * 反向关联（谁指向我）权重最高——那正是明细表、子表的位置，
   * 也是纯检索最容易漏掉的一半。正向关联次之，两跳再次之。
   */
  const candidates = new Map()
  const addCandidate = (name, reason, weight) => {
    if (!name || selfTables.has(name)) return
    if (!allTables.includes(name)) return
    const prev = candidates.get(name)
    if (!prev || weight > prev.weight) candidates.set(name, { reason, weight })
  }

  // 1. 反向关联：谁指向我
  for (const table of selfTables) {
    for (const edge of store.relationsTo(table)) {
      addCandidate(edge.from, `${edge.from}.${edge.columns.join(',')} → ${table}`, 3)
    }
  }
  // 2. 正向关联：我指向谁
  for (const table of selfTables) {
    for (const edge of store.relationsFrom(table)) {
      addCandidate(edge.to, `${table}.${edge.columns.join(',')} → ${edge.to}`, 2)
    }
  }

  // 3. 两跳路径：A → M ← B 这种中间表结构很常见
  //    （订单和商品通过 order_items 相连），只补一跳会让 AI 以为它们直接相连。
  if (candidates.size === 0) {
    for (const table of selfTables) {
      for (const edge of store.relationsFrom(table)) {
        for (const hop of store.relationsFrom(edge.to)) {
          addCandidate(hop.to, `${table} → ${edge.to} → ${hop.to}`, 1)
        }
        for (const hop of store.relationsTo(edge.to)) {
          addCandidate(hop.from, `${table} → ${edge.to} ← ${hop.from}`, 1)
        }
      }
      for (const edge of store.relationsTo(table)) {
        for (const hop of store.relationsTo(edge.from)) {
          addCandidate(hop.from, `${table} ← ${edge.from} ← ${hop.from}`, 1)
        }
      }
    }
  }

  const ordered = [...candidates.entries()].sort((a, b) => b[1].weight - a[1].weight)

  // 还有名额时，才用查询的相关性给补位候选排序——
  // 否则「订单和支付怎么关联」会把 order_items 排到 payments 前面
  // （因为 order_items 是反向关联、权重更高），答非所问。
  const scored = ordered.map(([tableName, info]) => {
    let score = 0
    try {
      const found = store.search(tableName, { limit: 3, expand: false })
      const row = found.rows.find((r) => r.rel_path === `${tableName}.sql`)
        ?? found.rows.find((r) => r.rel_path.endsWith(`${tableName}.sql`))
      if (row) {
        const relevance = store.search(question, { nodeIds: [row.node_id], limit: 1, expand: false })
        if (relevance.rows.length > 0) score += 2
        if (tokenize(row.text).some((t) => qTokens.has(t))) score += 1
      }
    } catch {
      // 检索失败不影响补关联，按低分处理
    }
    return { tableName, ...info, score }
  }).sort((a, b) => b.score - a.score || b.weight - a.weight)

  for (const { tableName, reason, weight, score } of scored) {
    // 已经命中的表不再重复
    if (hits.some((h) => h.path === `${tableName}.sql`)) continue

    // 一跳邻居无条件带出来：它们与已命中表有确定的连接关系，
    // 这本身就是答案的一部分（「这两张表怎么连」）。两跳仍需相关性证据。
    if (weight < 2 && score === 0) continue

    const found = store.search(tableName, { limit: 5, expand: false })
    const target = found.rows.find((row) => row.rel_path === `${tableName}.sql`)
      ?? found.rows.find((row) => row.rel_path.endsWith(`${tableName}.sql`))
    if (!target) continue

    out.push({ ...mapHit(target), relation: reason })
  }

  return out
}
