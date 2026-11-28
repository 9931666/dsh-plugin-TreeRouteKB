/**
 * 把库状态以 JSON 形式落到磁盘，供界面读取。
 *
 * 为什么需要这一层：
 *   Client 半与 Host 半的私有 RPC（host.call）依赖宿主侧的 Remote 注册，
 *   在当前 DSH 版本里从普通 bundle 中挂载不够可靠。为了让用户始终能看到
 *   「我有哪几个资料库、路径在哪、里面有什么」，这里把状态写成静态文件，
 *   界面只需要读文件即可，不再依赖运行时通道。
 *
 * 文件位置：<trkb_root>/state.json
 * 资料目录仍然零写入。
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import { listLibraries, trkbRoot } from './config.js'

/** 状态文件路径。 */
export function statePath() {
  return join(trkbRoot(), 'state.json')
}

/** 目录树最多收录多少条，防止巨型目录把文件撑爆。 */
const MAX_ENTRIES = 3000

/**
 * 读一个资料目录，产出扁平条目列表（目录在前、按名排序）。
 * 只读，不跟随符号链接，跳过 node_modules 与 .git。
 */
function listTree(root, limit = MAX_ENTRIES) {
  const entries = []

  function walk(dir, depth) {
    if (entries.length >= limit || depth > 8) return
    let names
    try {
      names = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    names.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const item of names) {
      if (entries.length >= limit) return
      if (item.isDirectory()) {
        if (item.name === 'node_modules' || item.name === '.git' || item.name === '.trkb') continue
      }
      const full = join(dir, item.name)
      let isDir = item.isDirectory()
      let size = 0
      if (!isDir && item.isFile()) {
        try {
          size = statSync(full).size
        } catch {
          size = 0
        }
      }
      if (!isDir && !item.isFile()) continue // 符号链接等一律跳过
      entries.push({
        path: relative(root, full).split(sep).join('/'),
        name: item.name,
        kind: isDir ? 'directory' : 'file',
        size,
        depth,
      })
      if (isDir) walk(full, depth + 1)
    }
  }

  walk(root, 0)
  return entries
}

/**
 * 重建状态文件。
 *
 * @param {{ withTrees?: boolean }} [options]
 *   withTrees 为 true 时把每个库的目录树一并写入（文件会大一些，
 *   但界面可以完全脱离 Host 通道工作）。
 */
export function writeState(options = {}) {
  const withTrees = options.withTrees ?? true
  const root = trkbRoot()

  const libraries = listLibraries().map((l) => {
    const item = {
      library_id: l.library_id,
      library_path: l.library_path,
      library_class: l.library_class,
      depth: l.depth,
      allow_slice: l.allow_slice ?? true,
      bytes: l.total_bytes ?? 0,
      files: l.files ?? 0,
      chunks: l.chunks ?? 0,
      partitions: l.partitions ?? 0,
      built_at: l.built_at,
    }
    if (withTrees) {
      item.entries = listTree(l.library_path)
      item.truncated = item.entries.length >= MAX_ENTRIES
    }
    return item
  })

  const state = {
    version: 1,
    trkb_root: root,
    generated_at: new Date().toISOString(),
    library_count: libraries.length,
    libraries,
  }

  try {
    mkdirSync(root, { recursive: true })
    writeFileSync(statePath(), `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    return { ok: true, path: statePath(), library_count: libraries.length }
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) }
  }
}

/** 读取状态文件；不存在时返回空状态。 */
export function readState() {
  try {
    return JSON.parse(readFileSync(statePath(), 'utf8'))
  } catch {
    return null
  }
}
