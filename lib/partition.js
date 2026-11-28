/**
 * 分区聚类 + 分层 manifest 生成（MapForge / RootMap）。
 *
 * v0 采用「低成本聚类」：不调用任何外部模型，纯本地算法的启发式聚类。
 * 这与录入深度旋钮对齐：
 *   quick    —— 只按目录结构分组
 *   standard —— 目录结构 + 语义关键词（默认）
 *   deep     —— 目录 + 关键词 + 更大的分区粒度
 *
 * 产出：partition 节点（虚拟分区，与物理目录无关）、leaf_group 节点（文档组）、
 * 以及一个只放顶级分区入口的 root 节点。
 */
import { createHash } from 'node:crypto'

import { extractKeywords } from './keywords.js'
import { estimateTokens } from './tokenize.js'

/** 生成稳定 UUID（v4 形态，来自内容哈希，保证同输入同结果）。 */
export function stableId(...parts) {
  const h = createHash('sha256').update(parts.join('\u0000')).digest('hex')
  return [
    h.slice(0, 8), h.slice(8, 12), `4${h.slice(13, 16)}`,
    `${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}`,
    h.slice(20, 32),
  ].join('-')
}

/**
 * 体量分级。
 * @param {number} totalBytes 资料总字节数
 * @returns {'small'|'middle'|'large'}
 */
export function classifyLibrarySize(totalBytes) {
  const mb = totalBytes / (1024 * 1024)
  if (mb < 200) return 'small'
  if (mb < 4096) return 'middle'
  return 'large'
}

/** 按体量决定路由深度与每层分区上限。 */
export function routingProfile(libraryClass) {
  switch (libraryClass) {
    case 'small':
      return { maxDepth: 2, maxPartitions: 12, leafGroupSize: 40 }
    case 'middle':
      return { maxDepth: 3, maxPartitions: 24, leafGroupSize: 25 }
    case 'large':
    default:
      return { maxDepth: 4, maxPartitions: 36, leafGroupSize: 15 }
  }
}

/** 文件路径首段目录名，作为天然的粗分组信号。 */
function topDirOf(relPath) {
  const parts = relPath.split('/')
  if (parts.length <= 1) return '.'
  return parts[0]
}

/**
 * 把带文本的文件列表聚类成虚拟分区。
 *
 * 策略：顶层目录做自然分组；skill 包天然独立成组。
 *
 * @param {Array<{ relative: string, text: string, size: number, kind: string, skill?: string }>} docs
 * @param {{ depth: 'quick'|'standard'|'deep', maxPartitions: number, leafGroupSize: number, maxDepth: number }} profile
 */
export function cluster(docs, profile) {
  const { depth, maxPartitions } = profile

  // skill 包天然是独立单元，先单独成组
  const skillGroups = new Map()
  const plain = []
  for (const d of docs) {
    if (d.skill) {
      const key = d.skill
      if (!skillGroups.has(key)) skillGroups.set(key, [])
      skillGroups.get(key).push(d)
    } else {
      plain.push(d)
    }
  }

  /** @type {Array<{ title: string, docs: any[], signal: string, keywords?: string[] }>} */
  const groups = []

  for (const [skillName, skillDocs] of skillGroups) {
    groups.push({
      title: `Skill：${skillName.split('/').pop()}`,
      docs: skillDocs,
      signal: 'skill',
      keywords: extractKeywords(skillDocs, 10),
    })
  }

  // 按顶层目录分组
  const byDir = new Map()
  for (const d of plain) {
    const dir = topDirOf(d.relative)
    if (!byDir.has(dir)) byDir.set(dir, [])
    byDir.get(dir).push(d)
  }

  const dirGroups = [...byDir.entries()].sort((a, b) => b[1].length - a[1].length)
  const kept = dirGroups.slice(0, maxPartitions)
  const remain = dirGroups.slice(maxPartitions)

  for (const [dir, dirDocs] of kept) {
    const group = {
      title: dir === '.' ? '根目录文档' : dir,
      docs: dirDocs,
      signal: 'dir',
    }
    // quick 模式不读正文做关键词，省时
    if (depth !== 'quick') group.keywords = extractKeywords(dirDocs, 12)
    else group.keywords = []
    groups.push(group)
  }

  if (remain.length > 0) {
    const rest = remain.flatMap(([, ds]) => ds)
    if (rest.length > 0) {
      groups.push({
        title: '其他文档',
        docs: rest,
        signal: 'dir',
        keywords: depth === 'quick' ? [] : extractKeywords(rest, 12),
      })
    }
  }

  return groups
}

/** 把一个分区的文件切成若干 leaf_group（文档组）。 */
export function splitLeafGroups(partitionTitle, docs, leafGroupSize) {
  const sorted = [...docs].sort((a, b) => a.relative.localeCompare(b.relative))
  const groups = []
  for (let i = 0; i < sorted.length; i += leafGroupSize) {
    groups.push(sorted.slice(i, i + leafGroupSize))
  }
  return groups.map((groupDocs, index) => {
    const label = groupDocs.length === 1
      ? groupDocs[0].relative
      : `${partitionTitle} 文档组 ${index + 1}`
    return {
      title: label,
      docs: groupDocs,
      idSeed: `${partitionTitle}::group${index}`,
      keywords: extractKeywords(groupDocs, 6),
    }
  })
}

/**
 * 生成节点的能力标签、排除标签、触发提示。
 */
export function describePartition(keywords) {
  const list = keywords ?? []
  return {
    // 能力标签：最能代表"这个分区适合解决什么"的词
    capability: list.slice(0, 6),
    // 排除标签：v0 不主动推断，留空给用户后续手工修正
    exclude: [],
    // 触发提示：作为路由打分的命中面
    triggerHint: list.slice(0, 12),
  }
}

/** 估算一个节点渲染给模型后的 token 开销。 */
export function nodeTokenEst(node) {
  const text = [
    node.title,
    (node.capability ?? []).join(' '),
    (node.triggerHint ?? []).join(' '),
  ].join(' ')
  return estimateTokens(text)
}
