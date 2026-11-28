/**
 * 叶子组划分。
 *
 * 设计要点（来自实测归因）：
 *   导航成本 ≈ 每层候选数 × 每个候选的渲染开销。
 *   实测发现叶子组过多（一个分区 36 组）会把导航成本推到和召回成本相当，
 *   路由完全失去优势。因此叶子组的首要目标是**少而准**，不是细。
 *
 * v0 策略：
 *   1. 按路径主题（最后一级目录）分组 —— 语义清晰、稳定、可解释
 *   2. 硬性上限：每个分区最多 maxGroups 个叶子组
 *   3. 超过上限时按文件数合并最小的组，而不是继续切细
 */

import { extractKeywords } from './keywords.js'

/** 从相对路径取最后一级目录作为主题。 */
function themeOf(relPath) {
  const parts = relPath.split('/')
  if (parts.length <= 1) return { key: '.', label: '根目录文件' }
  return { key: parts[parts.length - 2], label: parts[parts.length - 2] }
}

/**
 * @param {Array<{ relative: string, text: string, size: number }>} docs
 * @param {{ maxPerGroup: number, maxGroups?: number }} options
 * @returns {Array<{ title: string, docs: any[], keywords: string[], idSeed: string }>}
 */
export function clusterLeafGroups(docs, options) {
  const maxPerGroup = options.maxPerGroup ?? 25
  const maxGroups = options.maxGroups ?? 8
  if (docs.length === 0) return []

  // 1. 按最后一级目录分组
  let byTheme = new Map()
  for (const doc of docs) {
    const { key, label } = themeOf(doc.relative)
    if (!byTheme.has(key)) byTheme.set(key, { label, docs: [] })
    byTheme.get(key).docs.push(doc)
  }

  // 2. 组数超过上限：把最小的组并进"其他"
  if (byTheme.size > maxGroups) {
    const entries = [...byTheme.entries()].sort((a, b) => b[1].docs.length - a[1].docs.length)
    const kept = entries.slice(0, maxGroups - 1)
    const merged = entries.slice(maxGroups - 1)
    byTheme = new Map(kept)
    if (merged.length > 0) {
      const rest = merged.flatMap(([, v]) => v.docs)
      if (rest.length > 0) {
        byTheme.set('__other__', { label: `其他（${merged.length} 个目录）`, docs: rest })
      }
    }
  }

  // 3. 组内文件数超过上限时均分
  const groups = []
  for (const [key, theme] of byTheme) {
    const chunks = []
    for (let i = 0; i < theme.docs.length; i += maxPerGroup) {
      chunks.push(theme.docs.slice(i, i + maxPerGroup))
    }
    chunks.forEach((chunkDocs, index) => {
      const suffix = chunks.length > 1 ? ` (${index + 1}/${chunks.length})` : ''
      groups.push({
        title: `${theme.label}${suffix}`,
        docs: chunkDocs,
        keywords: extractKeywords(chunkDocs, 10),
        idSeed: `${key}::${index}`,
      })
    })
  }

  return groups
}

export { themeOf }
