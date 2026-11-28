/**
 * 宿主包解析兼容层。
 *
 * `@deepseek-ai/dsh-tools` 由 DSH 运行时提供。当插件从 profile 目录装载时，
 * 它不一定落在 profile 的模块解析路径上，直接 `import` 会抛
 * ERR_MODULE_NOT_FOUND，导致整个插件激活失败。
 *
 * 这里通过「把 DSH 安装目录加进 createRequire 的查找路径」来定位入口，
 * 再用动态 import 加载，并把结果缓存成同步可用的 `defineTool`。
 * 加载在模块顶层完成，因此 index.js 的 apply 仍是同步函数，
 * Cordis 能正常识别 `export const inject = ['tools']`。
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 候选查找起点：插件自身、DSH 安装目录及其上一级。 */
function candidateBases() {
  const bases = [import.meta.url]
  const installDir = process.env.DSH_INSTALL_DIR
  if (installDir) {
    bases.push(pathToFileURL(join(dirname(installDir), 'package.json')).href)
    bases.push(pathToFileURL(join(installDir, 'package.json')).href)
  }
  return bases
}

/** 找到 @deepseek-ai/dsh-tools 的入口文件绝对路径。 */
function locateDshTools() {
  for (const base of candidateBases()) {
    try {
      return createRequire(base).resolve('@deepseek-ai/dsh-tools')
    } catch {
      // 继续探测下一个起点
    }
  }
  return undefined
}

let defineTool

try {
  // 常规路径：插件被装在能解析宿主依赖的位置
  ;({ defineTool } = await import('@deepseek-ai/dsh-tools'))
} catch {
  // 退化路径：按 DSH 安装目录定位后加载
  const entry = locateDshTools()
  if (!entry) {
    throw new Error(
      'TreeRouteKB 需要 @deepseek-ai/dsh-tools 才能注册工具，但未能在当前 DSH 安装中找到它。'
      + ' 请确认插件是通过 DSH 插件管理器安装的，而不是被复制到其他目录。',
    )
  }
  ;({ defineTool } = await import(pathToFileURL(entry).href))
}

if (typeof defineTool !== 'function') {
  throw new Error('TreeRouteKB 加载到的 @deepseek-ai/dsh-tools 没有导出 defineTool。')
}

export { defineTool }
