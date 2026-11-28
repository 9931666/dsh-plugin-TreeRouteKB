/**
 * 对外统一门面：建库、查询、状态。
 *
 * 工具层（index.js）只负责参数校验与结果格式化，业务逻辑都在这里，
 * 这样命令行、测试、GUI 可以共用同一条管线。
 */
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { buildLibrary } from './build.js'
import {
  dbPathOf, findLibrary, libraryDir, listLibraries, saveRegistry, trkbRoot, upsertLibrary,
} from './config.js'
import { compare, flatQuery } from './flat.js'
import { stableId } from './partition.js'
import { routeQuery } from './route.js'
import { SCHEMA_VERSION, openStore } from './store.js'
import { writeState } from './state.js'

/**
 * 建库 / 重建。
 * @param {{
 *   libraryPath: string,
 *   depth?: 'quick'|'standard'|'deep',
 *   allowSlice?: boolean,
 *   forceClass?: 'small'|'middle'|'large',
 *   log?: (s: string) => void,
 * }} options
 */
export async function init(options) {
  const libraryPath = resolve(options.libraryPath)
  const log = options.log ?? (() => {})

  // 库身份由原始路径派生（v0 不做自动识别，见 DEFERRED 2.5）
  const libraryId = stableId(libraryPath).slice(0, 8)
  const dataDir = libraryDir(libraryId)

  const result = await buildLibrary({
    libraryPath,
    dataDir,
    depth: options.depth ?? 'standard',
    allowSlice: options.allowSlice ?? true,
    forceClass: options.forceClass,
    log,
  })

  upsertLibrary({
    library_id: libraryId,
    library_path: libraryPath,
    data_dir: dataDir,
    library_class: result.library_class,
    depth: result.depth,
    allow_slice: result.allow_slice,
    files: result.files_indexed,
    chunks: result.chunks,
    partitions: result.partitions,
    total_bytes: result.total_bytes,
    schema_version: SCHEMA_VERSION,
    built_at: new Date().toISOString(),
    elapsed_ms: result.elapsed_ms,
    rejected: result.files_rejected,
    unreadable: result.files_unreadable,
  })

  // 同步刷新界面用的状态文件，面板无需任何运行时通道即可读到最新库列表
  writeState()

  return result
}

/**
 * 查询。mode: route | flat | both
 * @param {{ question: string, libraryId?: string, mode?: 'route'|'flat'|'both', limit?: number }} options
 */
export function query(options) {
  const all = listLibraries()

  // 多库且未指定：静默取「最新那个」很容易查错库，这里明确告知用户有哪些可选
  if (!options.libraryId && all.length > 1) {
    const names = all
      .slice()
      .sort((a, b) => String(b.built_at ?? '').localeCompare(String(a.built_at ?? '')))
      .map((l) => `  · ${l.library_id}  ${l.library_path}（${l.library_class}）`)
      .join('\n')
    throw new Error(
      `当前有 ${all.length} 个知识库，请用 library_id 指定要查哪一个：\n${names}\n`
      + ' 也可以传库路径，或路径末段的目录名。',
    )
  }

  const library = findLibrary(options.libraryId)
  if (!library) {
    throw new Error('没有已建库。请先运行 trkb_init 建库，例如 trkb_init({ library_path: "D:/notes" })。')
  }
  const store = openStore(dbPathOf(library.library_id))
  try {
    const limit = options.limit ?? 8

    if (options.mode === 'both') {
      const result = compare(store, options.question, routeQuery, { limit })
      return { library_id: library.library_id, question: options.question, ...result }
    }
    if (options.mode === 'flat') {
      const result = flatQuery(store, options.question, { limit })
      return { library_id: library.library_id, question: options.question, ...result }
    }
    const result = routeQuery(store, options.question, { limit })
    return { library_id: library.library_id, question: options.question, ...result }
  } finally {
    store.close()
  }
}

/** 库状态。 */
export function status(options = {}) {
  const registry = listLibraries()
  const target = options.libraryId ? findLibrary(options.libraryId) : undefined

  const describe = (entry) => {
    const dbPath = dbPathOf(entry.library_id)
    let liveStats = null
    try {
      const store = openStore(dbPath)
      liveStats = store.stats()
      store.close()
    } catch {
      liveStats = null
    }
    return {
      library_id: entry.library_id,
      library_path: entry.library_path,
      library_class: entry.library_class,
      depth: entry.depth,
      bytes: entry.total_bytes,
      files: liveStats?.files ?? entry.files,
      chunks: liveStats?.chunks ?? entry.chunks,
      partitions: entry.partitions,
      schema_version: entry.schema_version,
      built_at: entry.built_at,
      elapsed_ms: entry.elapsed_ms,
      data_dir: entry.data_dir,
      db_path: dbPath,
      healthy: liveStats != null,
    }
  }

  const libraries = target ? [describe(target)] : registry.map(describe)
  return {
    trkb_root: trkbRoot(),
    library_count: libraries.length,
    libraries,
  }
}

/** 删除一个库的索引（不动原始资料）。 */
export function forget(libraryId) {
  const dir = libraryDir(libraryId)
  rmSync(dir, { recursive: true, force: true })
  const rest = listLibraries().filter((l) => l.library_id !== libraryId)
  saveRegistry({ libraries: rest })
  return { removed: libraryId, data_dir: dir }
}

/**
 * 读一个数据库地图的索引分析结果。
 *
 * 分析在建图时就算好存在 meta 里，这里只是读回来——
 * 不重新解析 DDL，也不连接数据库，所以这个工具永远是毫秒级。
 *
 * @param {{ libraryId?: string }} [options]
 */
export function analyzeDatabaseMap(options = {}) {
  const library = findLibrary(options.libraryId)
  if (!library) {
    throw new Error('没有已建库。请先用 trkb_db_import 建一个数据库地图。')
  }
  if (library.kind !== 'database') {
    throw new Error(`「${library.library_path}」是文件资料库，没有表结构可分析。请指定一个数据库地图。`)
  }

  const store = openStore(dbPathOf(library.library_id))
  try {
    const raw = store.getMeta('analysis.json')
    const build = store.getMeta('build.json')
    if (!raw) {
      throw new Error('这个库是在索引分析功能上线前建的，请重新运行 trkb_db_import 重建后再分析。')
    }
    const analysis = JSON.parse(raw)
    return {
      library_id: library.library_id,
      library_path: library.library_path,
      title: build ? JSON.parse(build).title : undefined,
      ...analysis,
    }
  } finally {
    store.close()
  }
}
