/**
 * 扁平 RAG 对照组：全库无差别检索。
 *
 * 这是 TreeRouteKB 的基线。对照实验拿它和路由模式比 token 与召回，
 * 同时也是"根层零候选"时的兜底通道（DEFERRED 2.2）。
 */
import { estimateTokens } from './tokenize.js'

/**
 * 把 bm25 分数收敛成安全的数字。
 * bm25 是负数，很小的值经 toFixed(4) 会变成 -0，
 * 而 -0 在 JSON 往返中会丢失符号，导致宿主的无损校验失败。
 * 详见 route.js 里同名函数的注释。
 */
function safeScore(value) {
  const n = Number(Number(value).toFixed(4))
  if (!Number.isFinite(n)) return 0
  return n + 0
}

/**
 * @param {import('./store.js').Store} store
 * @param {string} question
 * @param {{ limit?: number }} [options]
 */
export function flatQuery(store, question, options = {}) {
  const limit = options.limit ?? 8
  const startedAt = Date.now()

  const { rows } = store.search(question, { limit })
  const hits = rows.map((row) => ({
    path: row.rel_path,
    abs_path: row.abs_path,
    kind: row.kind,
    skill: row.skill ?? null,
    snippet: row.text.slice(0, 500),
    score: safeScore(row.score),
    chunk_ordinal: row.ordinal,
  }))

  // 扁平模式的 token 开销 = 召回片段本身（没有导航开销）
  const tokensUsed = hits.reduce((s, h) => s + estimateTokens(h.snippet), 0)

  return {
    mode: 'flat',
    navigation: [],
    hits,
    // 扁平模式没有路由过程，也就没有"表之间怎么连"，
    // 但字段必须存在：上层输出校验不接受 undefined。
    links: [],
    tokens_used: tokensUsed,
    fallback: null,
    elapsed_ms: Date.now() - startedAt,
  }
}

/**
 * 并排对比：同一问题同时跑路由与扁平，给出 token 与命中的差异。
 * 这是"证明思路有效"的核心工具。
 *
 * 公平性说明：两边使用同一份问题、同一个 limit，
 * 但路由会主动收窄召回条数（它锁定了精确子树，不需要铺开取）。
 */
export function compare(store, question, routeFn, options = {}) {
  const limit = options.limit ?? 8
  const flat = flatQuery(store, question, { limit })
  const routed = routeFn(store, question, options)

  const flatPaths = new Set(flat.hits.map((h) => h.path))
  const routedPaths = new Set(routed.hits.map((h) => h.path))
  const overlap = [...routedPaths].filter((p) => flatPaths.has(p))

  // 召回率：路由命中的文件里，有多少也被扁平命中
  const recall = routedPaths.size === 0
    ? 0
    : overlap.length / routedPaths.size
  // 覆盖度：扁平命中的文件里，路由找到了多少
  const coverage = flatPaths.size === 0
    ? (routedPaths.size === 0 ? 1 : 0)
    : overlap.length / flatPaths.size

  const tokenRatio = flat.tokens_used === 0
    ? null
    : Number((routed.tokens_used / flat.tokens_used).toFixed(3))

  return {
    mode: 'both',
    question,
    route: {
      tokens_used: routed.tokens_used,
      hits: routed.hits.length,
      paths: [...routedPaths],
      navigation_levels: routed.navigation.length,
      fallback: routed.fallback,
      chosen_path: routed.navigation.filter((n) => n.chosen).map((n) => n.chosen),
    },
    flat: {
      tokens_used: flat.tokens_used,
      hits: flat.hits.length,
      paths: [...flatPaths],
    },
    metrics: {
      token_ratio: tokenRatio,
      recall_vs_flat: Number(recall.toFixed(3)),
      coverage_vs_flat: Number(coverage.toFixed(3)),
      overlap_files: overlap.length,
      only_in_flat: [...flatPaths].filter((p) => !routedPaths.has(p)),
      only_in_route: [...routedPaths].filter((p) => !flatPaths.has(p)),
    },
  }
}
