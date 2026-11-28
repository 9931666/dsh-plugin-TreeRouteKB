/**
 * 让面板能读到库数据：把 Host 方法暴露成 Remote 端点。
 *
 * 背景（踩过的坑，写下来免得重走）：
 *   - Client 半用 `host.call('trkb/list')` 取数据，需要 Host 侧有对应的 Remote 端点
 *   - 官方 `Remote(name)` 是标准 TypeScript 装饰器，但纯 JS 也能用：
 *     手动喂一个符合标准的 decorator context，它通过 context.addInitializer
 *     把标记写进原型上的 "@deepseek-ai/dsh-typert-protocol/remote-methods"
 *   - 必须在**实例上**执行那个 initializer，它用 getPrototypeOf(this) 找原型
 *
 * 依赖解析：
 *   插件从 profile 装载时未必能解析到宿主侧的包，这里多路探测：
 *   常规解析 → DSH_INSTALL_DIR → 进程主模块 → 已加载模块的安装根。
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 标记落在原型上的属性名，与 dsh-typert-protocol 内部常量一致。 */
const REMOTE_METHODS_KEY = '@deepseek-ai/dsh-typert-protocol/remote-methods'

const PKG = '@deepseek-ai/dsh-typert-protocol'

/** 收集所有可能的模块解析起点。 */
function candidateBases() {
  const bases = [import.meta.url]

  const installDir = process.env.DSH_INSTALL_DIR
  if (installDir) {
    bases.push(pathToFileURL(join(dirname(installDir), 'package.json')).href)
    bases.push(pathToFileURL(join(installDir, 'package.json')).href)
  }

  const argv1 = process.argv[1]
  if (argv1) {
    try {
      bases.push(pathToFileURL(join(dirname(argv1), 'package.json')).href)
    } catch { /* 忽略 */ }
  }

  return bases
}

/**
 * 在已加载的 CommonJS 缓存里找任意 @deepseek-ai 包的安装根，
 * 用它作为解析起点——这能覆盖「条件裁剪/软链接」导致的常规解析失败。
 */
function installRootBases() {
  const out = []
  let cache
  try {
    cache = createRequire(import.meta.url).cache
  } catch {
    return out
  }
  for (const key of Object.keys(cache)) {
    const m = key.match(/^(.*[/\\]node_modules)[/\\]@deepseek-ai[/\\]/)
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

/** 找到 typert 协议包的入口绝对路径。 */
function locateTypertProtocol() {
  for (const base of candidateBases()) {
    try {
      return createRequire(base).resolve(PKG)
    } catch { /* 下一个起点 */ }
  }
  for (const root of installRootBases()) {
    try {
      return createRequire(join(root, 'noop.js')).resolve(PKG)
    } catch { /* 下一个根 */ }
  }
  return undefined
}

let typertPromise

/** 加载 typert 协议模块：先常规解析，再按定位到的路径加载。 */
function loadTypert() {
  if (!typertPromise) {
    typertPromise = (async () => {
      try {
        return await import(PKG)
      } catch {
        const entry = locateTypertProtocol()
        if (!entry) {
          throw new Error(
            `TreeRouteKB 需要 ${PKG} 才能让面板读取数据，但未能在当前 DSH 安装中找到它。`,
          )
        }
        return import(pathToFileURL(entry).href)
      }
    })()
  }
  return typertPromise
}

/**
 * 给一个类方法打上 Remote 标记。
 * @param {Function} ctor 拥有该方法的类
 * @param {string} methodName 方法名，同时也是客户端调用的端点名
 * @param {object} typert dsh-typert-protocol 模块对象
 */
function markRemoteMethod(ctor, methodName, typert) {
  const initializers = []
  const descriptor = {
    kind: 'method',
    name: methodName,
    static: false,
    private: false,
    access: {
      has: (obj) => methodName in obj,
      get: (obj) => obj[methodName],
    },
    addInitializer(fn) {
      initializers.push(fn)
    },
  }

  // Remote(name) 返回标准装饰器；套用后它只登记 initializer
  typert.Remote(methodName)(ctor.prototype[methodName], descriptor)

  // initializer 必须在实例上执行：内部用 getPrototypeOf(this) 反推原型
  const instance = Object.create(ctor.prototype)
  for (const init of initializers) init.call(instance)

  return ctor.prototype[REMOTE_METHODS_KEY]
}

/**
 * 构建 Trkb 的 Remote 服务类。
 *
 * 服务名 `trkb` 就是客户端调用的命名空间：
 *   host.call('trkb/list') → TrkbService 实例的 list()
 *
 * @param {Record<string, Function>} handlers 方法名 → 实现
 */
export async function buildRemoteService(handlers) {
  const typert = await loadTypert()
  const entries = Object.entries(handlers)

  const TrkbRemote = class TrkbRemote extends typert.TypertRemoteService {
    constructor(ctx) {
      super(ctx, 'trkb')
    }
  }

  for (const [name, impl] of entries) {
    TrkbRemote.prototype[name] = impl
    markRemoteMethod(TrkbRemote, name, typert)
  }

  return TrkbRemote
}

/**
 * 直接在给定 Context 上实例化服务。
 *
 * `ctx.plugin()` 走的是 Cordis 的 fiber 异步启动流程，服务注册发生在
 * 启动过程中，时序不好把握。这里直接 new 出来，Service 构造函数会在
 * 当前 Context 上同步完成注册，拿到确定的结果。
 *
 * @param {object} ctx Host Context
 * @param {Function} ServiceClass buildRemoteService 的返回值
 * @returns {{ ok: boolean, service?: object, error?: string }}
 */
export function mountRemoteService(ctx, ServiceClass) {
  try {
    // 已存在同名服务就不要再建，避免重复注册被拒绝
    const existing = typeof ctx.get === 'function' ? ctx.get('trkb') : undefined
    if (existing) return { ok: true, service: existing, already: true }

    const service = new ServiceClass(ctx)
    return { ok: true, service }
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) }
  }
}

export { REMOTE_METHODS_KEY }
