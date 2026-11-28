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
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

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
 * 从索引里读出数据库地图的节点树。
 *
 * 数据库库没有物理目录，它的"树"是节点表里的 schema → 业务域 → 表。
 * 这里转成和文件树一样的扁平条目格式，前端可以复用同一套渲染。
 */
function readDatabaseTree(dbPath) {
  let db
  try {
    if (!existsSync(dbPath)) return []
    // 只读打开，读完必须立刻关闭：
    // 否则后续重建库时会对同一个文件持有读写冲突。
    db = new DatabaseSync(dbPath, { readOnly: true })
    // 带上 files.rel_path：叶子节点靠它区分「表」「视图」「存储过程」。
    // 只靠标题猜不出来——三者都是纯名字，混在一起时用户会以为视图也是表。
    const rows = db.prepare(`
      SELECT n.id, n.parent_id, n.title, n.node_type, n.depth, n.file_count,
             (SELECT f.rel_path FROM files f WHERE f.node_id = n.id LIMIT 1) AS rel_path
      FROM nodes n
      ORDER BY n.depth, n.priority DESC, n.title
    `).all()

    // 拼成扁平条目：从根往下的 title 链作为 path
    const byId = new Map()
    for (const r of rows) byId.set(r.id, r)

    /**
     * 从逻辑路径判断这条叶子是什么。
     *
     * 建图时视图存成 `view_<name>.sql`、存储过程/函数存成 `routine_<name>.sql`、
     * 表就是 `<name>.sql`。用前缀区分，界面上就能一眼看出来。
     */
    function objectKindOf(relPath) {
      const base = String(relPath ?? '')
      if (!base) return null
      if (base.split('/').pop().startsWith('view_')) return 'view'
      if (base.split('/').pop().startsWith('routine_')) return 'routine'
      if (base.endsWith('.sql')) return 'table'
      return null
    }

    function pathOf(row) {
      const parts = []
      let cur = row
      let guard = 0
      while (cur && guard < 12) {
        parts.unshift(cur.title)
        cur = cur.parent_id ? byId.get(cur.parent_id) : null
        guard += 1
      }
      // 去掉根节点（标题形如「演示数据库 根图」）
      return parts.filter((p) => !/根图$/.test(p)).join('/')
    }

    // 根图的直接子节点（schema 或业务域）缩进为 0；
    // 根图本身 depth=0，所以减 1 就对。
    return rows
      .filter((r) => r.node_type !== 'root')
      .map((r) => ({
        path: pathOf(r),
        name: r.title,
        kind: r.node_type === 'leaf_group' ? 'file' : 'directory',
        depth: Math.max(0, r.depth - 1),
        size: 0,
        isTable: r.node_type === 'leaf_group',
        // 叶子对象的真实类型：table / view / routine（数据库库才有）
        objectKind: r.node_type === 'leaf_group' ? objectKindOf(r.rel_path) : null,
      }))
  } catch {
    return []
  } finally {
    try { db?.close() } catch { /* 忽略 */ }
  }
}

/**
 * 重建状态文件。
 *
 * @param {{ withTrees?: boolean }} [options]
 */
export function writeState(options = {}) {
  const withTrees = options.withTrees ?? true
  const root = trkbRoot()

  const libraries = listLibraries().map((l) => {
    const isDb = l.kind === 'database'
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
      // 类型与来源：面板据此区分「数据库地图」和「文件资料库」
      kind: isDb ? 'database' : 'files',
      dialect: l.dialect ?? null,
      source: l.source ?? null,
    }

    if (withTrees) {
      if (isDb) {
        // 数据库地图没有物理目录，树来自索引里的节点表
        item.entries = readDatabaseTree(join(l.data_dir, 'index.db'))
        item.truncated = false
        item.database = true
      } else {
        item.entries = listTree(l.library_path)
        item.truncated = item.entries.length >= MAX_ENTRIES
      }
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
