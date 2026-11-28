/**
 * TreeRouteKB Host 插件入口。
 *
 * 注册三个工具：trkb_init / trkb_query / trkb_status。
 * 另提供一个 Remote 服务，让左侧面板能读到库列表与文档树。
 * 所有索引写入都在 ~/.trkb/ 下，原始资料目录保持只读。
 */
import { existsSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { listLibraries, trkbRoot } from './lib/config.js'
import { init, query, status } from './lib/tree.js'
import { defineTool } from './lib/host.js'
import { buildRemoteService } from './lib/remote.js'

export const name = 'tree-route-kb'

/** 工具注册需要 tools 服务。 */
export const inject = ['tools']

/**
 * 构建给面板用的 Remote 服务。
 *
 * 客户端调用方式：
 *   host.call('trkb/list')            → 所有库的概要
 *   host.call('trkb/tree', { library_id })  → 某个库的文档树
 *
 * 这部分在模块顶层完成（需要异步加载 typert），
 * 以保证下面的 apply 仍是同步导出、inject 能被 Cordis 正确识别。
 */
const TrkbRemote = await buildRemoteService({
  /** 所有已建库的概要。 */
  list() {
    const libraries = listLibraries().map((l) => ({
      library_id: l.library_id,
      library_path: l.library_path,
      library_class: l.library_class,
      depth: l.depth,
      allow_slice: l.allow_slice,
      bytes: l.total_bytes ?? 0,
      files: l.files ?? 0,
      chunks: l.chunks ?? 0,
      partitions: l.partitions ?? 0,
      built_at: l.built_at,
      data_dir: l.data_dir,
    }))
    return {
      trkb_root: trkbRoot(),
      library_count: libraries.length,
      libraries,
    }
  },

  /**
   * 某个库对应的原始资料目录树。
   * 直接读磁盘（只读），返回扁平条目列表供前端渲染成树。
   */
  async tree(request) {
    const ref = request?.libraryId ?? request?.library_id
    const library = ref
      ? listLibraries().find((l) => l.library_id === ref || l.library_path === ref)
      : listLibraries()[0]
    if (!library) return { ok: false, error: '没有已建库' }

    const root = library.library_path
    if (!existsSync(root)) {
      return { ok: false, error: `资料目录不存在：${root}` }
    }

    const entries = []
    const MAX = 2000

    async function walk(dir, depth) {
      if (entries.length >= MAX || depth > 6) return
      let names
      try {
        names = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      // 目录在前，文件在后，各自按名称排序
      names.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
        return a.name.localeCompare(b.name)
      })
      for (const item of names) {
        if (entries.length >= MAX) break
        if (item.name === 'node_modules' || item.name === '.git') continue
        const full = join(dir, item.name)
        const rel = relative(root, full).split(sep).join('/')
        entries.push({
          path: rel,
          name: item.name,
          kind: item.isDirectory() ? 'directory' : 'file',
          depth,
        })
        if (item.isDirectory()) await walk(full, depth + 1)
      }
    }

    await walk(root, 0)
    return {
      ok: true,
      root,
      library_id: library.library_id,
      truncated: entries.length >= MAX,
      entries,
    }
  },

  /**
   * 在系统资源管理器里定位并选中一个文件。
   *
   * 只接受「已注册库目录之内」的路径，避免变成任意文件打开器。
   * @param {{ path: string }} request 文件绝对路径
   */
  async reveal(request) {
    const target = String(request?.path ?? '')
    if (!target) return { ok: false, error: '缺少 path' }

    // 只允许打开已建库目录内的文件
    const normalized = target.replace(/\//g, '\\').toLowerCase()
    const allowed = listLibraries().some((l) => {
      const root = String(l.library_path).replace(/\//g, '\\').toLowerCase()
      return normalized === root || normalized.startsWith(`${root}\\`)
    })
    if (!allowed) return { ok: false, error: '不在任何已建资料库目录之内' }
    if (!existsSync(target)) return { ok: false, error: `文件不存在：${target}` }

    const { spawn } = await import('node:child_process')
    const platform = process.platform
    try {
      if (platform === 'win32') {
        // explorer /select,<path> 会打开资源管理器并选中该文件
        spawn('explorer.exe', [`/select,${target}`], { detached: true, stdio: 'ignore' }).unref()
      } else if (platform === 'darwin') {
        spawn('open', ['-R', target], { detached: true, stdio: 'ignore' }).unref()
      } else {
        const { dirname } = await import('node:path')
        spawn('xdg-open', [dirname(target)], { detached: true, stdio: 'ignore' }).unref()
      }
      return { ok: true, path: target }
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) }
    }
  },
})

export function apply(ctx) {
  const log = (msg) => ctx.logger?.debug?.(`[trkb] ${msg}`)

  // 挂载 Remote 服务，面板才能 host.call('trkb/...')
  //
  // ctx.plugin() 返回一个 fiber（PromiseLike）。服务在 fiber 启动过程中
  // 由 TypertRemoteService 构造函数注册，因此这里必须等它真正 settle，
  // 否则面板可能在服务出现前就发起调用。
  let remoteFiber
  try {
    remoteFiber = ctx.plugin(TrkbRemote)
    Promise.resolve(remoteFiber).then(
      () => log('remote service active'),
      (err) => log(`remote service 启动失败：${err?.message ?? err}`),
    )
  } catch (err) {
    log(`remote service 挂载失败：${err?.message ?? err}`)
  }

  // ---- trkb_init ----------------------------------------------------------
  ctx.tools.register(defineTool({
    name: 'trkb_init',
    description: [
      '为一套本地资料建立 TreeRouteKB 导航索引（建库或重建）。',
      '扫描目录、归一化文本、生成虚拟分区与分层导航图，并建立全文索引。',
      '索引写在 ~/.trkb/ 下，原始资料目录不会被写入。',
      'depth 控制录入深度：quick 只按目录分组不读正文；standard（默认）读正文提取语义标签；deep 更细。',
      'allow_ai_slice 控制是否允许 AI 自行切分资料：true（默认）把长文档切成片段分别索引，',
      '命中更精准但同一份文件可能在结果里出现多次；false 则整份文件作为一个整体索引，结果里一份文件只出现一次。',
    ].join(' '),
    parameters: {
      library_path: {
        type: 'string',
        required: true,
        description: '要建立索引的资料目录绝对路径。',
      },
      depth: {
        type: 'string',
        enum: ['quick', 'standard', 'deep'],
        description: '录入深度，默认 standard。',
      },
      allow_ai_slice: {
        type: 'boolean',
        description: '是否允许 AI 自行把一份资料切成多个片段：true（默认）检索更精准；false 整份文件作为整体索引。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean', required: true },
          library_id: { type: 'string', required: true },
          files_indexed: { type: 'integer', required: true },
          partitions: { type: 'integer', required: true },
          elapsed_ms: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          `建库完成：${value.library_id}`,
          `资料目录 ${value.library_path}（${value.library_class} 库，${value.total_mb} MB）`,
          `索引 ${value.files_indexed} 个文件 / ${value.chunks} 个片段，${value.partitions} 个虚拟分区`,
          `AI 自行切片：${value.allow_ai_slice ? '已开启（长文档切成片段，命中更精准）' : '已关闭（整份文件作为整体索引）'}`,
          `跳过 ${value.files_rejected} 个（格式不支持），无法解析 ${value.files_unreadable} 个`,
          `耗时 ${value.elapsed_ms} ms，索引位于 ${value.data_dir}`,
        ].join('\n'),
      }],
    },
    async execute(args) {
      const libraryPath = String(args.library_path ?? '').trim()
      if (!libraryPath) throw new Error('library_path 不能为空')
      if (!existsSync(libraryPath)) throw new Error(`目录不存在：${libraryPath}`)
      if (!statSync(libraryPath).isDirectory()) throw new Error(`不是目录：${libraryPath}`)

      const progress = []
      const result = await init({
        libraryPath,
        depth: args.depth ?? 'standard',
        allowSlice: args.allow_ai_slice ?? true,
        log: (m) => progress.push(m),
      })

      return {
        ok: true,
        library_id: result.library_id,
        library_path: result.library_path,
        library_class: result.library_class,
        data_dir: result.data_dir,
        depth: result.depth,
        allow_ai_slice: result.allow_slice,
        files_indexed: result.files_indexed,
        files_rejected: result.files_rejected,
        files_unreadable: result.files_unreadable,
        partitions: result.partitions,
        chunks: result.chunks,
        total_mb: Number((result.total_bytes / 1024 / 1024).toFixed(2)),
        elapsed_ms: result.elapsed_ms,
        rejected_sample: result.rejected.slice(0, 20),
        progress,
      }
    },
  }))

  // ---- trkb_query ---------------------------------------------------------
  ctx.tools.register(defineTool({
    name: 'trkb_query',
    description: [
      '在 TreeRouteKB 知识库中查询。默认走分层路由：读根图、逐层收窄、在叶子做局部召回，',
      '返回导航路径（读了哪些层、选了哪个分支、为什么、置信度）以及命中的资料片段。',
      'mode="flat" 走全库无差别检索（对照组）；mode="both" 同时跑两者，给出 token 与召回对比。',
    ].join(' '),
    parameters: {
      question: { type: 'string', required: true, description: '要查询的问题或关键词。' },
      library_id: { type: 'string', description: '库 ID 或库路径；省略时使用最近建库的那个。' },
      mode: {
        type: 'string',
        enum: ['route', 'flat', 'both'],
        description: 'route=分层路由（默认），flat=扁平检索，both=并排对比。',
      },
      limit: { type: 'integer', description: '最多返回的片段数，默认 8。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { source: { type: 'string' } } },
      render: (_args, value) => {
        if (value.mode === 'both') {
          return [{
            type: 'text',
            text: [
              `【对照结果】${value.question}`,
              `路由：${value.route.tokens_used} token，命中 ${value.route.hits} 条`,
              `扁平：${value.flat.tokens_used} token，命中 ${value.flat.hits} 条`,
              `token 比值 ${value.metrics.token_ratio}（<1 表示路由更省），召回重叠 ${value.metrics.recall_vs_flat}`,
            ].join('\n'),
          }]
        }
        const nav = (value.navigation ?? [])
          .map((n) => `  L${n.level} ${n.chosen ?? '(未选中)'} ← ${n.reason}（置信 ${n.confidence}）`)
          .join('\n')
        const hits = (value.hits ?? [])
          .map((h, i) => `  ${i + 1}. ${h.path}\n     ${h.snippet.slice(0, 160).replace(/\s+/g, ' ')}`)
          .join('\n')
        return [{
          type: 'text',
          text: [
            `【${value.mode === 'flat' ? '扁平检索' : '路由导航'}】${value.question}`,
            nav ? `导航路径：\n${nav}` : '',
            value.fallback ? `已兜底：${value.fallback.reason}` : '',
            hits ? `命中：\n${hits}` : '（无命中）',
            `消耗约 ${value.tokens_used} token，耗时 ${value.elapsed_ms} ms`,
          ].filter(Boolean).join('\n'),
        }]
      },
    },
    async execute(args) {
      const question = String(args.question ?? '').trim()
      if (!question) throw new Error('question 不能为空')
      const result = query({
        question,
        libraryId: args.library_id,
        mode: args.mode ?? 'route',
        limit: args.limit ?? 8,
      })
      return { source: 'trkb', ...result }
    },
  }))

  // ---- trkb_status --------------------------------------------------------
  ctx.tools.register(defineTool({
    name: 'trkb_status',
    description: [
      '查看 TreeRouteKB 的库状态：已建索引的库列表、体量、文件数、分区数、索引位置与健康状态。',
      '也用于确认索引根目录（trkb_root）位置。',
    ].join(' '),
    parameters: {
      library_id: { type: 'string', description: '只看某一个库；省略时列出全部。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { source: { type: 'string' } } },
      render: (_args, value) => {
        if (value.library_count === 0) {
          return [{ type: 'text', text: `还没有已建的库。索引根目录：${value.trkb_root}` }]
        }
        const lines = value.libraries.map((l) => [
          `  ${l.library_id}  ${l.library_path}`,
          `    ${l.library_class} 库，${(l.bytes / 1024 / 1024).toFixed(2)} MB，`,
          `${l.files} 文件 / ${l.chunks} 片段 / ${l.partitions} 分区，`,
          `${l.healthy ? '健康' : '索引缺失'}，建于 ${l.built_at}`,
        ].join(''))
        return [{
          type: 'text',
          text: [`索引根目录：${value.trkb_root}`, `共 ${value.library_count} 个库：`, ...lines].join('\n'),
        }]
      },
    },
    async execute(args) {
      return { source: 'trkb', ...status({ libraryId: args.library_id }) }
    },
  }))

  log(`ready; trkb_root=${trkbRoot()}; libraries=${listLibraries().length}`)
}
