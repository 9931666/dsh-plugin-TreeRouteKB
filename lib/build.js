/**
 * 建库流程（MapForge）：扫描 → 归一化 → 切块 → 聚成虚拟分区 → 写分层 manifest。
 *
 * 全程不写原始资料目录；索引落在 ~/.trkb/libraries/<library_id>/。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  classifyLibrarySize, cluster, describePartition, nodeTokenEst,
  routingProfile, splitLeafGroups, stableId,
} from './partition.js'
import { clusterLeafGroups } from './clustering.js'
import { hashContent, readAsText, scanTree } from './scanner.js'
import { SCHEMA_VERSION, openStore } from './store.js'
import { chunk, estimateTokens } from './tokenize.js'

/**
 * 建库主流程。
 * @param {object} options
 * @param {string} options.libraryPath 原始资料目录
 * @param {string} options.dataDir ~/.trkb/libraries/<library_id>
 * @param {'quick'|'standard'|'deep'} [options.depth]
 * @param {boolean} [options.allowSlice] 是否允许把一份资料切成多个片段索引（默认 true）
 * @param {'small'|'middle'|'large'} [options.forceClass] 强制体量档位（演示库用）
 * @param {(msg: string) => void} [options.log] 进度回调
 */
export async function buildLibrary(options) {
  const startedAt = Date.now()
  const depth = options.depth ?? 'standard'
  const allowSlice = options.allowSlice ?? true
  const log = options.log ?? (() => {})
  const libraryPath = options.libraryPath
  const dataDir = options.dataDir

  mkdirSync(dataDir, { recursive: true })
  const dbPath = join(dataDir, 'index.db')
  const store = openStore(dbPath)
  store.clear()

  // 1. 扫描
  log('扫描目录树…')
  const scan = await scanTree(libraryPath, {
    onProgress: ({ scanned, accepted }) => log(`  已扫描 ${scanned} 个文件，接纳 ${accepted} 个`),
  })
  log(`扫描完成：接纳 ${scan.accepted.length}，拒收 ${scan.rejected.length}，错误 ${scan.errors.length}`)

  // 2. 读取并归一化
  log('读取并归一化文本…')
  /** @type {Array<{ relative: string, text: string, size: number, kind: string, absolute: string, mtimeMs: number, skill?: string, tier: number, degraded?: boolean }>} */
  const docs = []
  const unreadable = []
  for (const file of scan.accepted) {
    const result = await readAsText(file)
    if (result.text == null) {
      unreadable.push({ path: file.relative, reason: result.reason })
      continue
    }
    const text = result.text.trim()
    if (!text) {
      unreadable.push({ path: file.relative, reason: '内容为空' })
      continue
    }
    docs.push({
      relative: file.relative,
      absolute: file.absolute,
      size: file.size,
      mtimeMs: file.mtimeMs,
      kind: file.kind,
      tier: file.tier,
      skill: file.skill,
      text,
      degraded: Boolean(result.degraded),
    })
  }
  log(`可索引文档 ${docs.length} 个，不可读 ${unreadable.length} 个`)

  // 3. 体量分级 + 路由参数
  const totalBytes = docs.reduce((sum, d) => sum + d.size, 0)
  // forceClass 用于演示库：资料很少但想展示某一档的行为
  const libraryClass = options.forceClass ?? classifyLibrarySize(totalBytes)
  const profile = routingProfile(libraryClass)
  const libraryId = stableId(libraryPath).slice(0, 8)

  // 4. 聚类成虚拟分区
  log(`资料体量 ${(totalBytes / 1024 / 1024).toFixed(2)} MB → ${libraryClass} 库，开始聚类分区…`)
  const groups = cluster(docs, { depth, ...profile })
  log(`聚类完成：${groups.length} 个虚拟分区`)

  // 5. 写节点与文件、切块
  log('生成分层目录与全文索引…')
  const rootId = 'root'
  const rootNode = {
    id: rootId,
    nodeType: 'root',
    title: '根图',
    capability: [],
    exclude: [],
    triggerHint: [],
    priority: 100,
    depth: 0,
    fileCount: docs.length,
    byteSizeHint: totalBytes,
    fallback: { mode: 'flat', threshold: 0.35 },
  }

  let chunkCount = 0
  const insertChunks = []

  store.transaction(() => {
    store.insertNode(rootNode)

    for (const group of groups) {
      const partId = stableId(libraryId, 'partition', group.title)
      const desc = describePartition(group.keywords)
      const partBytes = group.docs.reduce((s, f) => s + f.size, 0)

      const leafGroups = clusterLeafGroups(group.docs, {
        maxPerGroup: profile.leafGroupSize,
        maxGroups: 6,
      })
      const partNode = {
        id: partId,
        parentId: rootId,
        nodeType: 'partition',
        title: group.title,
        capability: desc.capability,
        exclude: desc.exclude,
        triggerHint: desc.triggerHint,
        priority: Math.min(99, 50 + Math.round(group.docs.length / 2)),
        depth: 1,
        fileCount: group.docs.length,
        byteSizeHint: partBytes,
        fallback: { mode: 'flat', threshold: 0.35 },
      }
      partNode.selfTokenEst = nodeTokenEst(partNode)
      store.insertNode(partNode)

      for (const leaf of leafGroups) {
        const leafId = stableId(libraryId, 'leaf', partId, leaf.idSeed)
        const leafBytes = leaf.docs.reduce((s, f) => s + f.size, 0)
        const leafDesc = describePartition(leaf.keywords)
        const leafNode = {
          id: leafId,
          parentId: partId,
          nodeType: 'leaf_group',
          title: leaf.title,
          capability: leafDesc.capability.slice(0, 4),
          exclude: [],
          triggerHint: leafDesc.triggerHint.slice(0, 8),
          priority: 50,
          depth: 2,
          fileCount: leaf.docs.length,
          byteSizeHint: leafBytes,
          fallback: { mode: 'flat', threshold: 0.35 },
        }
        leafNode.selfTokenEst = nodeTokenEst(leafNode)
        store.insertNode(leafNode)

        for (const doc of leaf.docs) {
          const fileId = stableId(libraryId, 'file', doc.relative)
          const contentHash = hashContent(doc.text)

          // 是否允许 AI 自行切分资料（allow_ai_slice）：
          //   true  —— 按长度切成多个片段分别索引，检索粒度细，命中更精准，
          //            但同一份文件可能在结果里出现多次
          //   false —— 整份文件作为一个片段索引，检索粒度粗，但结果里一份文件只出现一次
          const pieces = allowSlice ? chunk(doc.text) : [doc.text]
          const tokenEst = pieces.reduce((sum, p) => sum + estimateTokens(p), 0)

          store.insertFile({
            id: fileId,
            relPath: doc.relative,
            absPath: doc.absolute,
            kind: doc.kind,
            tier: doc.tier,
            size: doc.size,
            mtimeMs: doc.mtimeMs,
            contentHash,
            skill: doc.skill,
            nodeId: leafId,
            tokenEst,
          })

          pieces.forEach((text, ordinal) => {
            insertChunks.push({
              id: `${fileId}-${ordinal}`,
              fileId,
              nodeId: leafId,
              ordinal,
              title: doc.relative,
              text,
            })
          })
          chunkCount += pieces.length
        }
      }
    }

    // FTS 单独插（避免事务里字符串切分开销影响回滚粒度）
  })

  // 6. 批量写全文索引
  log(`写入全文索引（${chunkCount} 个片段）…`)
  const BATCH = 500
  for (let i = 0; i < insertChunks.length; i += BATCH) {
    const batch = insertChunks.slice(i, i + BATCH)
    store.transaction(() => {
      for (const c of batch) store.insertChunk(c)
    })
  }

  // 7. 元信息
  store.setMeta('library_id', libraryId)
  store.setMeta('schema_version', String(SCHEMA_VERSION))
  store.setMeta('library_path', libraryPath)
  store.setMeta('library_class', libraryClass)
  store.setMeta('depth', depth)
  store.setMeta('allow_slice', allowSlice ? '1' : '0')
  store.setMeta('total_bytes', String(totalBytes))
  store.setMeta('built_at', new Date().toISOString())
  store.setMeta('file_count', String(docs.length))
  store.setMeta('chunk_count', String(chunkCount))

  const stats = store.stats()
  store.close()

  const elapsedMs = Date.now() - startedAt
  return {
    library_id: libraryId,
    library_path: libraryPath,
    library_class: libraryClass,
    data_dir: dataDir,
    db_path: dbPath,
    depth,
    allow_slice: allowSlice,
    files_indexed: docs.length,
    files_rejected: scan.rejected.length,
    files_unreadable: unreadable.length,
    partitions: groups.length,
    chunks: chunkCount,
    total_bytes: totalBytes,
    elapsed_ms: elapsedMs,
    rejected: scan.rejected.slice(0, 50),
    unreadable: unreadable.slice(0, 50),
    errors: scan.errors.slice(0, 20),
    stats,
  }
}
