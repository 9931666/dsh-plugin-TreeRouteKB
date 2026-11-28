/**
 * DerefTree 路由引擎：从根图逐层解引用，收窄候选，最后在叶子做局部召回。
 *
 * 每一次选择都产出审计记录（候选集 / 选择 / 理由 / 置信度），
 * 这是产品"资料选择透明"卖点的实现。
 *
 * 打分依据：FTS 在该子树内的实际命中。路由判断与最终召回能力对齐——
 * 子树里真能检索到相关内容，才会被选中，而不是靠脆弱的字符串比对。
 */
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
 * 计算节点自身标签与查询的匹配度。
 *
 * 为什么需要这个：只看"子树内检索命中数"会系统性压低小分区。
 * 一个有 2 个条目的「视图与函数」分区，命中数天然比 200 个文件的
 * 代码分区低，哪怕它正是用户要的。
 *
 * 打分要点：**按"最佳单标签匹配质量"计分，而不是数命中个数。**
 * 数个数会让标签多的分区占便宜——实测「客户档案」有 6 个标签都含"客户"，
 * 而「视图与函数」只有"累计"一个精确命中，按个数算后者永远输。
 *
 * 具体做法：
 *   1. 每个标签算「它与查询的重合比例」——标签的 bigram 有多少命中查询
 *   2. 取所有标签里的最高分作为该分区的标签分
 *   3. 查询很短时（如 2-3 个词），精确命中的权重自然更高
 *
 * @returns {number} 0 到 1 的匹配强度
 */
function tagMatchScore(node, queryTokens) {
  const qSet = new Set(queryTokens)
  if (qSet.size === 0) return 0

  const tags = [...(node.capability ?? []), ...(node.triggerHint ?? [])]
  if (tags.length === 0) return 0

  let best = 0
  for (const tag of tags) {
    const tagTokens = tokenize(tag)
    if (tagTokens.length === 0) continue

    // 标签有多少 bigram 落在查询里
    const hit = tagTokens.filter((t) => qSet.has(t)).length
    if (hit === 0) continue

    // 质量 = 命中比例 × 完全命中加成
    // 完全命中（标签的每个 bigram 都在查询里）得满分
    const ratio = hit / tagTokens.length
    const exactBonus = ratio === 1 ? 1 : ratio
    // 标签越短越锋利："累计"比"客户档案"更具体
    const crisp = tagTokens.length <= 2 ? 1 : 0.85

    const score = exactBonus * crisp
    if (score > best) best = score
  }
  return Math.min(1, best)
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
    const { rows } = store.search(question, { nodeIds: subtreeIds, limit: 20 })
    const bestScore = rows.length > 0 ? Math.abs(Number(rows[0].score)) : 0
    const tagScore = tagMatchScore(node, queryTokens)

    // 综合分：
    //   hitPart 衡量"这个子树里能捞出多少东西"
    //   tagScore 衡量"这个分区的职责是否就是用户问的事"
    // 标签精确命中应该压过命中数量——否则小而精准的分区永远输给大分区。
    const hitPart = Math.min(1, Math.log1p(rows.length) / 3)
    const combined = hitPart * 0.4 + tagScore * 0.6

    scored.push({
      node,
      hits: rows.length,
      bestScore,
      tagScore,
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
      mode: 'route', navigation: [], hits: [], tokens_used: 0,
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
        mode: 'route', navigation, hits: [], tokens_used: tokensUsed,
        fallback: { reason: '路由逐层无命中', mode: 'flat' },
        elapsed_ms: Date.now() - startedAt,
      }
    }

    viable.sort((a, b) => b.combined - a.combined || b.hits - a.hits || b.node.priority - a.node.priority)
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
      const { rows } = store.search(question, { nodeIds: [best.node.id], limit })
      const hits = rows.map(mapHit)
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

      return {
        mode: 'route',
        path: navigation.filter((n) => n.chosen_id).map((n) => n.chosen_id),
        navigation, hits, tokens_used: tokensUsed, fallback: null,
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
    navigation, hits, tokens_used: tokensUsed,
    fallback: { reason: '达到最大路由深度，在已锁定子树内召回', mode: 'scoped_flat' },
    elapsed_ms: Date.now() - startedAt,
  }
}

function mapHit(row) {
  return {
    path: row.rel_path,
    abs_path: row.abs_path,
    kind: row.kind,
    skill: row.skill ?? null,
    snippet: row.text.slice(0, 500),
    score: Number(Number(row.score).toFixed(4)),
    chunk_ordinal: row.ordinal,
  }
}

/**
 * 关联扩展：为一组命中补充"与它相关"的其他条目。
 *
 * 场景：用户问「订单和支付怎么关联」，路由可能只选中了 orders 表。
 * 但真正的问题是两张表怎么连，所以要把 payments 也带出来——
 * 尤其是当查询词里出现了那张表的名字时。
 *
 * 判定依据：命中的内容里提到了某张表名，而且查询里也提到了它。
 * 这比全库再搜一遍便宜得多，而且不会引入无关结果。
 *
 * @returns {Array<object>} 相关条目的命中结构
 */
function collectRelated(store, hits, question) {
  const out = []
  if (hits.length === 0) return out

  const qTokens = new Set(tokenize(question))

  // 1. 从已命中内容里提取"它指向的表"（A → B 形式的正向关联）
  const referenced = new Set()
  for (const hit of hits) {
    const re = /→\s*([A-Za-z_][\w]*)\s*\(/g
    let m
    while ((m = re.exec(hit.snippet))) referenced.add(m[1])
  }

  // 2. 从已命中文件名提取"它自己是谁"
  const selfTables = new Set()
  for (const hit of hits) {
    const base = hit.path.replace(/\.sql$/, '').split('.').pop()
    if (base) selfTables.add(base)
  }

  // 3. 反向关联：谁引用了已命中的表
  //    （「订单和支付怎么关联」里，orders 不会提到 payments，
  //      但 payments 的内容里有 order_id → orders(id)）
  //
  //    注意：不能用「→ orders」这种带符号的检索式，
  //    bigram 分词会把箭头丢掉。改为搜表名，再在结果里检查箭头。
  const referring = new Set()
  for (const table of selfTables) {
    const found = store.search(table, { limit: 30, expand: false })
    for (const row of found.rows) {
      const base = row.rel_path.replace(/\.sql$/, '').split('.').pop()
      if (!base || selfTables.has(base)) continue
      // 确认这条内容里确实有指向该表的外键
      if (new RegExp(`→\\s*${table}\\s*\\(`, 'i').test(row.text)) {
        referring.add(base)
      }
    }
  }

  // 4. 只在候选表与查询相关时才补进来，避免无限扩散。
  //
  //    关键：不能要求「查询里出现表名」——用户问「订单和支付怎么关联」，
  //    表名是 payments，查询里写的是「支付」，永远对不上。
  //    改为用候选表自己的内容（含中文注释）与查询的匹配度来判断。
  const candidates = [...referenced, ...referring]
  for (const tableName of candidates) {
    if (hits.some((h) => h.path.startsWith(tableName))) continue

    // 直接搜这个表名，拿到它的内容
    const found = store.search(tableName, { limit: 5, expand: false })
    const target = found.rows.find((row) => row.rel_path.startsWith(`${tableName}.`))
    if (!target) continue

    // 用该表内容与查询做一次相关性判断
    const relevance = store.search(question, { nodeIds: [target.node_id], limit: 1, expand: false })
    const matched = relevance.rows.length > 0

    // 或者：表名拆词后出现在查询里（中文表名的情况）
    const nameInQuery = qTokens.has(tableName.toLowerCase())
    const tokenMatch = tokenize(target.text)
      .filter((t) => qTokens.has(t)).length >= 1

    if (!matched && !nameInQuery && !tokenMatch) continue
    out.push(mapHit(target))
  }

  return out
}
