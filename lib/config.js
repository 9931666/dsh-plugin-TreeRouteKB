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

/** 一个库的数据库路径。 */
export function dbPathOf(libraryId) {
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
 */
export function findLibrary(ref) {
  const registry = loadRegistry()
  if (!ref) {
    return registry.libraries
      .slice()
      .sort((a, b) => String(b.built_at ?? '').localeCompare(String(a.built_at ?? '')))[0]
  }
  // 支持按 library_id、完整路径或路径末段（目录名）匹配
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const target = norm(ref)
  return registry.libraries.find((l) => l.library_id === ref)
    ?? registry.libraries.find((l) => norm(l.library_path) === target)
    ?? registry.libraries.find((l) => norm(l.library_path).endsWith(`/${target}`))
}

export function listLibraries() {
  return loadRegistry().libraries
}
