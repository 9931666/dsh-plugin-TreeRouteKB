/**
 * 查询结果渲染：把路由/检索的内部结果包装成模型友好的输出。
 *
 * 设计原则（这是实际使用中最影响体验的地方）：
 *   1. 给出**绝对路径**，让模型可以直接读取文件，而不是还要拼路径
 *   2. 片段要带**上下文位置**，让模型知道这段在文件的什么位置
 *   3. 导航审计保持简洁，只保留"为什么选这条路"的关键信息
 *   4. 明确标注 token 消耗，便于判断是否值得继续深挖
 */

/** 单条命中渲染成模型可读的一段文本。 */
function renderHit(hit, index) {
  const lines = []
  const where = hit.chunk_ordinal != null ? `（第 ${hit.chunk_ordinal + 1} 段）` : ''
  lines.push(`${index + 1}. ${hit.path}${where}`)
  lines.push(`   绝对路径: ${hit.abs_path}`)
  if (hit.skill) lines.push(`   所属技能包: ${hit.skill}`)
  // 关联字段说明"这条为什么被带进来"，避免 AI 把它当成恰好命中的无关表
  if (hit.relation) lines.push(`   关联: ${hit.relation}`)
  const snippet = String(hit.snippet ?? '').replace(/\s+/g, ' ').trim()
  lines.push(`   内容: ${snippet.slice(0, 300)}${snippet.length > 300 ? '…' : ''}`)
  return lines.join('\n')
}

/**
 * 渲染一次查询结果。
 *
 * @param {object} result trkb_query 的返回值
 * @returns {string}
 */
export function renderQueryResult(result) {
  const parts = []

  const modeLabel = result.mode === 'flat'
    ? '全库检索'
    : result.mode === 'both'
      ? '对照实验'
      : '分层路由'

  parts.push(`【${modeLabel}】${result.question ?? ''}`)

  // 对照模式：直接给结论
  if (result.mode === 'both') {
    const m = result.metrics ?? {}
    parts.push('')
    parts.push(`路由：${result.route?.tokens_used ?? 0} token，命中 ${result.route?.hits ?? 0} 条`)
    parts.push(`全库：${result.flat?.tokens_used ?? 0} token，命中 ${result.flat?.hits ?? 0} 条`)
    parts.push(`token 比值 ${m.token_ratio ?? '—'}（< 1 表示路由更省）`)
    parts.push(`召回重叠 ${m.recall_vs_flat ?? '—'}，覆盖 ${m.coverage_vs_flat ?? '—'}`)
    if (m.only_in_flat?.length) {
      parts.push(`仅全库检索命中：${m.only_in_flat.slice(0, 5).join('、')}`)
    }
    return parts.join('\n')
  }

  // 导航路径：这是"可解释性"的体现
  const nav = result.navigation ?? []
  if (nav.length > 0) {
    parts.push('')
    parts.push('导航路径：')
    for (const step of nav) {
      if (!step.chosen) {
        parts.push(`  L${step.level} 无候选（${step.reason}）`)
        continue
      }
      parts.push(`  L${step.level} → ${step.chosen}（置信 ${step.confidence}）`)
      parts.push(`       ${step.reason}`)
    }
  }

  // 兜底说明
  if (result.fallback) {
    parts.push('')
    parts.push(`⚠ 已降级：${result.fallback.reason}`)
  }

  // 命中列表
  const hits = result.hits ?? []
  parts.push('')

  // 关联路径放在命中列表之前：
  // AI 真正需要的是"这几张表怎么连"，而不是先读一堆表档案再自己拼。
  const links = result.links ?? []
  if (links.length > 0) {
    parts.push('关联路径（可直接照此写 JOIN）：')
    for (const link of links) {
      const type = link.hops === 1 ? '直连' : `经 ${link.hops - 1} 张中间表`
      parts.push(`  · ${link.detail}    [${type}]`)
    }
    parts.push('')
  }

  if (hits.length === 0) {
    parts.push('没有命中任何资料。')
    parts.push('建议：换个说法再试，或用 mode="flat" 做全库检索。')
  } else {
    parts.push(`命中 ${hits.length} 条资料：`)
    parts.push('')
    hits.forEach((hit, i) => parts.push(renderHit(hit, i)))
  }

  parts.push('')
  parts.push(`本次消耗约 ${result.tokens_used ?? 0} token，耗时 ${result.elapsed_ms ?? 0} ms。`)

  return parts.join('\n')
}
