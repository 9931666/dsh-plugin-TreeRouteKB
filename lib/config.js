/**
 * 库配置与索引目录管理。
 *
 * 索引外置：所有索引都放在 ~/.trkb/libraries/<library_id>/，
 * 原始资料目录零写入（v0-SCOPE 四）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 索引根目录：优先 DSH 的 home，其次用户主目录。 */
export function trkbRoot() {
  const base = process.env.TRKB_HOME
    || (process.env.DSH_HOME ? join(process.env.DSH_HOME, 'trkb') : join(homedir(), '.trkb'))
  return base
}

export function librariesDir() {
  return join(trkbRoot(), 'libraries')
}

export function registriesFile() {
  return join(trkbRoot(), 'libraries.json')
}

/** 一个库的索引目录。 */
export function libraryDir(libraryId) {
  return join(librariesDir(), libraryId)
}

/**
 * 一个库的数据库路径。
 *
 * 优先按注册表里记录的 data_dir 定位——数据库地图这类库的目录名
 * 由导入时决定，不一定等于 library_id，按 ID 推算会找不到。
 */
export function dbPathOf(libraryId) {
  const entry = listLibraries().find((l) => l.library_id === libraryId)
  if (entry?.data_dir) return join(entry.data_dir, 'index.db')
  return join(libraryDir(libraryId), 'index.db')
}

/**
 * 库注册表：记录 library_id → 原始资料路径的映射。
 * v0 只支持手动绑定，不做自动识别（DEFERRED 2.5）。
 */
export function loadRegistry() {
  const file = registriesFile()
  if (!existsSync(file)) return { libraries: [] }
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(data.libraries)) return { libraries: [] }
    return data
  } catch {
    return { libraries: [] }
  }
}

export function saveRegistry(registry) {
  mkdirSync(trkbRoot(), { recursive: true })
  writeFileSync(registriesFile(), `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
}

export function upsertLibrary(entry) {
  const registry = loadRegistry()
  const index = registry.libraries.findIndex((l) => l.library_id === entry.library_id)
  if (index >= 0) registry.libraries[index] = { ...registry.libraries[index], ...entry }
  else registry.libraries.push(entry)
  saveRegistry(registry)
  return entry
}

/**
 * 按 ID 或路径查找库。
 *
 * ref 为空时取最近建库的那个——但**只在只有一个库时才是明确的**。
 * 多库场景下会由调用方（tree.js）把这个歧义告诉用户。
 *
 * 支持的写法：库 ID、完整路径、路径末段目录名、数据库库的标题
 * （数据库库的 library_path 形如「数据库：电商系统」）。
 */
export function findLibrary(ref) {
  const registry = loadRegistry()
  if (!ref) {
    return registry.libraries
      .slice()
      .sort((a, b) => String(b.built_at ?? '').localeCompare(String(a.built_at ?? '')))[0]
  }

  const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const target = norm(ref)
  const libs = registry.libraries
  const pick = (fn) => libs.find(fn)

  return pick((l) => l.library_id === ref)
    ?? pick((l) => norm(l.library_path) === target)
    ?? pick((l) => norm(l.library_path).endsWith(`/${target}`))
    // 数据库库：路径形如「数据库：电商系统」，支持按标题或「数据库：标题」匹配
    ?? pick((l) => norm(l.library_path) === `数据库：${target}`)
    ?? pick((l) => norm(l.library_path).endsWith(`：${target}`))
}

export function listLibraries() {
  return loadRegistry().libraries
}
