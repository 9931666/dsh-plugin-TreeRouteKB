/**
 * DerefTree 路由引擎：从根图逐层解引用，收窄候选，最后在叶子做局部召回。
 *
 * 每一次选择都产出审计记录（候选集 / 选择 / 理由 / 置信度），
 * 这是产品"资料选择透明"卖点的实现。
 *
 * 打分依据：FTS 在该子树内的实际命中。路由判断与最终召回能力对齐——
 * 子树里真能检索到相关内容，才会被选中，而不是靠脆弱的字符串比对。
 */
import { estimateTokens } from './tokenize.js'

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
 * 用 FTS 实测每个候选子树内的相关性。
 * @returns {Array<{ node: any, hits: number, bestScore: number, matched: string[] }>}
 */
function scoreChildren(store, children, question) {
  const scored = []
  for (const node of children) {
    const subtreeIds = collectDescendants(store, node.id)
    const { rows } = store.search(question, { nodeIds: subtreeIds, limit: 20 })
    const bestScore = rows.length > 0 ? Math.abs(Number(rows[0].score)) : 0
    scored.push({
      node,
      hits: rows.length,
      bestScore,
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
    const viable = scored.filter((s) => s.hits > 0)
    const totalHits = viable.reduce((sum, s) => sum + s.hits, 0)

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

    viable.sort((a, b) => b.hits - a.hits || b.bestScore - a.bestScore || b.node.priority - a.node.priority)
    const best = viable[0]
    const confidence = totalHits > 0 ? best.hits / totalHits : 0

    navigation.push({
      level,
      candidates: scored.slice(0, 8).map((s) => ({
        title: s.node.title, hits: s.hits,
        score: Number(s.bestScore.toFixed(3)), matched: s.matched,
      })),
      chosen: best.node.title,
      chosen_id: best.node.id,
      confidence: Number(confidence.toFixed(3)),
      reason: `子树内检索命中 ${best.hits} 条${best.matched.length ? `，如 ${best.matched[0]}` : ''}`,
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
