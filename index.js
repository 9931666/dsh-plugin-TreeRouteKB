/**
 * TreeRouteKB Host 插件入口。
 *
 * 注册三个工具：trkb_init / trkb_query / trkb_status。
 * 另注册两个只读 HTTP 路由，让左侧面板能读到库列表与文档树：
 *   GET /trkb/state.json       库列表 + 每个库的目录树
 *   GET /trkb/reveal?path=...  在系统资源管理器中定位文件
 * 所有索引写入都在 ~/.trkb/ 下，原始资料目录保持只读。
 */
import { existsSync } from 'node:fs'

import { dbPathOf, findLibrary, libraryDir, listLibraries, trkbRoot, upsertLibrary } from './lib/config.js'
import { readState, writeState } from './lib/state.js'
import { importDdl } from './lib/dbimport.js'
import { detectClients, dumpSchema, fetchRowEstimates } from './lib/dbconnect.js'
import { init, query, status } from './lib/tree.js'
import { renderQueryResult } from './lib/render.js'
import { defineTool } from './lib/host.js'

export const name = 'tree-route-kb'

/** 工具注册需要 tools 服务；webServer 用于给面板提供数据。 */
export const inject = ['tools', 'webServer']

/**
 * 读取一个已建库目录内的文本文件，用于面板预览。
 *
 * 安全约束与 reveal 一致：只允许读已建库目录内的文件；
 * 超过阈值的文件截断返回，避免把大文件塞进浏览器。
 *
 * @param {string} target 文件绝对路径
 * @param {number} limit 最多返回多少字符
 */
async function readFileForPreview(target, limit = 4000) {
  if (!target) return { error: '缺少 path' }
  if (!isInsideLibrary(target)) return { error: '不在任何已建资料库目录之内' }
  if (!existsSync(target)) return { error: `文件不存在：${target}` }

  const { readFile, stat } = await import('node:fs/promises')
  try {
    const info = await stat(target)
    if (!info.isFile()) return { error: '不是文件' }
    // 超过 5MB 的文件不预览，避免卡住浏览器
    if (info.size > 5 * 1024 * 1024) {
      return { error: `文件过大（${(info.size / 1024 / 1024).toFixed(1)} MB），无法预览` }
    }
    const buf = await readFile(target)
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    } catch {
      try {
        text = new TextDecoder('gb18030').decode(buf)
      } catch {
        text = new TextDecoder('utf-8').decode(buf)
      }
    }
    // 含大量 NUL 视为二进制
    const probe = text.slice(0, 2000)
    if (probe.includes('\u0000')) return { error: '二进制文件，无法预览' }

    const truncated = text.length > limit
    return { text: truncated ? text.slice(0, limit) : text, truncated, size: info.size }
  } catch (err) {
    return { error: String(err?.message ?? err) }
  }
}

/** 判断路径是否落在某个已建库目录之内。 */
function isInsideLibrary(target) {
  const normalized = String(target).replace(/\//g, '\\').toLowerCase()
  return listLibraries().some((l) => {
    const root = String(l.library_path).replace(/\//g, '\\').toLowerCase()
    return normalized === root || normalized.startsWith(`${root}\\`)
  })
}

/**
 * 在系统资源管理器里定位并选中一个文件。
 *
 * 只接受「已注册库目录之内」的路径，避免变成任意文件打开器。
 * @param {string} target 文件绝对路径
 */
async function revealPath(target) {
  if (!target) return { ok: false, error: '缺少 path' }
  if (!isInsideLibrary(target)) return { ok: false, error: '不在任何已建资料库目录之内' }
  if (!existsSync(target)) return { ok: false, error: `文件不存在：${target}` }

  const { spawn } = await import('node:child_process')
  try {
    if (process.platform === 'win32') {
      spawn('explorer.exe', [`/select,${target}`], { detached: true, stdio: 'ignore' }).unref()
    } else if (process.platform === 'darwin') {
      spawn('open', ['-R', target], { detached: true, stdio: 'ignore' }).unref()
    } else {
      const { dirname } = await import('node:path')
      spawn('xdg-open', [dirname(target)], { detached: true, stdio: 'ignore' }).unref()
    }
    return { ok: true, path: target }
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) }
  }
}

export function apply(ctx) {
  const log = (msg) => ctx.logger?.debug?.(`[trkb] ${msg}`)
  // 同时打到 info，方便在宿主日志里看到注册结果
  const note = (msg) => {
    log(msg)
    try { ctx.logger?.info?.(`[trkb] ${msg}`) } catch { /* logger 不可用 */ }
  }

  // ---- 给面板提供数据的 HTTP 路由 -----------------------------------------
  //
  // Client 半取不到稳定的 Host RPC 通道，但可以发普通 HTTP 请求读 JSON。
  // 这两个路由都只读：state.json 每次请求时重新扫描目录，
  // 保证界面看到的是当前真实状态。
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer && typeof webServer.register === 'function') {
    // 直接用 register 返回的 disposer 挂到 ctx.effect 上：
    // ctx.effect 需要的是「清理函数」，而不是「注册函数本身」。
    // 之前的写法把注册放进 effect 回调里，回调没被调用时路由就永远不存在。
    try {
      const disposeState = webServer.register({
        kind: 'exact',
        path: '/trkb/state.json',
        resource: async () => {
          const result = writeState({ withTrees: true })
          if (!result.ok) return Response.json({ error: result.error }, { status: 500 })
          return Response.json(readState() ?? { libraries: [] })
        },
      })
      if (typeof disposeState === 'function') ctx.effect(() => disposeState)

      const disposeReveal = webServer.register({
        kind: 'exact',
        path: '/trkb/reveal',
        resource: async (request) => {
          const url = new URL(request.url)
          const outcome = await revealPath(url.searchParams.get('path') ?? '')
          return Response.json(outcome, { status: outcome.ok ? 200 : 400 })
        },
      })
      if (typeof disposeReveal === 'function') ctx.effect(() => disposeReveal)

      // 文件内容预览（面板单击文件时用）
      const disposeFile = webServer.register({
        kind: 'exact',
        path: '/trkb/file',
        resource: async (request) => {
          const url = new URL(request.url)
          const limit = Number(url.searchParams.get('limit')) || 4000
          const outcome = await readFileForPreview(url.searchParams.get('path') ?? '', limit)
          return Response.json(outcome, { status: outcome.error ? 400 : 200 })
        },
      })
      if (typeof disposeFile === 'function') ctx.effect(() => disposeFile)

      note('http routes registered: /trkb/state.json, /trkb/reveal, /trkb/file')
    } catch (err) {
      note(`http route 注册失败：${err?.message ?? err}`)
    }
  } else {
    note('webServer 不可用，面板将无法读取数据')
  }

  // 启动时先写一次，避免首次打开面板时是空的
  try {
    writeState({ withTrees: true })
  } catch (err) {
    log(`初始状态写入失败：${err?.message ?? err}`)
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
      render: (_args, value) => [{
        type: 'text',
        text: renderQueryResult({ source: 'trkb', ...value }),
      }],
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

  // ---- trkb_db_import -----------------------------------------------------
  ctx.tools.register(defineTool({
    name: 'trkb_db_import',
    description: [
      '把数据库的表结构导入成一个可路由的"数据库地图"资料库。',
      '两种用法：',
      '  1. 传 sql_text：贴入 CREATE TABLE 语句（mysqldump --no-data 或 pg_dump --schema-only 导出）',
      '  2. 传 connection：直连数据库拉取结构（需要本机装了 mysqldump / pg_dump）',
      '解析出表名、字段、主键、外键关联与注释，按业务域自动分组，生成分层导航。',
      '之后可以用 trkb_query 问「订单和退款怎么关联」「商品库存存在哪张表」。',
      '支持 MySQL 与 PostgreSQL。只读结构，不读取任何数据行。',
    ].join(' '),
    parameters: {
      sql_text: {
        type: 'string',
        description: 'DDL 文本（与 connection 二选一）。用 mysqldump --no-data 导出最省事。',
      },
      dialect: {
        type: 'string',
        enum: ['mysql', 'postgres'],
        description: '数据库类型，用 connection 方式时必填。',
      },
      title: {
        type: 'string',
        description: '资料库名称，例如「电商系统」。默认「数据库地图」。',
      },
      host: { type: 'string', description: 'connection 方式：主机地址，默认 127.0.0.1。' },
      port: { type: 'integer', description: 'connection 方式：端口，MySQL 默认 3306，PostgreSQL 默认 5432。' },
      user: { type: 'string', description: 'connection 方式：数据库用户名。' },
      password: { type: 'string', description: 'connection 方式：数据库密码。只通过环境变量传给子进程，不会出现在命令行里。' },
      database: { type: 'string', description: 'connection 方式：数据库名。' },
      schema: { type: 'string', description: 'connection 方式（PostgreSQL）：只导入某个 schema，默认全部。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          library_id: { type: 'string', required: true },
          tables: { type: 'integer', required: true },
          domains: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          `数据库地图已建立：${value.title}（${value.library_id}）`,
          value.source === 'connection'
            ? `来源：直连 ${value.dialect} 拉取结构`
            : '来源：贴入的 DDL 文本',
          `解析出 ${value.tables} 张表，归为 ${value.domains} 个业务域，${value.chunks} 个检索片段`,
          value.errors?.length ? `有 ${value.errors.length} 条语句未能解析：${value.errors.slice(0, 3).join('; ')}` : '',
          '',
          '现在可以用 trkb_query 提问了，比如：',
          '  · 订单和退款是怎么关联的',
          '  · 商品库存存在哪张表',
          '  · 用户下单后可以退款吗',
          '',
          `耗时 ${value.elapsed_ms} ms。`,
        ].filter(Boolean).join('\n'),
      }],
    },
    async execute(args) {
      const sqlTextInput = String(args.sql_text ?? '').trim()
      const useConnection = Boolean(args.connection === true || args.database)

      let sqlText = sqlTextInput
      let source = 'text'
      let dialect = args.dialect
      let rowEstimates = new Map()

      // 直连模式：先用命令行客户端导出结构
      if (!sqlText && useConnection) {
        if (!args.dialect) throw new Error('直连模式需要指定 dialect（mysql 或 postgres）')
        const clients = detectClients()
        const hasClient = args.dialect === 'mysql' ? clients.mysql : clients.postgres
        if (!hasClient) {
          const need = args.dialect === 'mysql' ? 'mysqldump' : 'pg_dump'
          throw new Error(
            `没有找到 ${need}，无法直连数据库。\n`
            + `两种解决办法：\n`
            + `  1. 安装 ${args.dialect === 'mysql' ? 'MySQL' : 'PostgreSQL'} 客户端并加入 PATH\n`
            + `  2. 用 trkb_db_import 的 sql_text 参数贴入导出的结构`,
          )
        }
        const conn = {
          host: args.host,
          port: args.port,
          user: args.user,
          password: args.password,
          database: args.database,
          schema: args.schema,
        }
        const dumped = await dumpSchema(args.dialect, conn)
        sqlText = dumped.sql
        source = 'connection'

        // 顺带取一次表规模估算，让地图能标出热点表
        try {
          rowEstimates = await fetchRowEstimates(args.dialect, conn)
        } catch {
          // 拿不到不影响主流程
        }
      }

      if (!sqlText) {
        throw new Error('需要提供 sql_text（贴入 DDL）或 database（直连拉取）其中之一。')
      }
      if (!/CREATE\s+TABLE/i.test(sqlText)) {
        throw new Error('没有找到 CREATE TABLE 语句。请确认导出的是表结构而不是数据。')
      }

      const title = String(args.title ?? '数据库地图').trim()
      const libId = `db-${Buffer.from(title).toString('hex').slice(0, 8)}`
      const dataDir = libraryDir(libId)

      const result = await importDdl({ sqlText, dataDir, title, rowEstimates })

      upsertLibrary({
        library_id: result.library_id,
        library_path: `数据库：${title}`,
        data_dir: result.data_dir,
        library_class: 'small',
        depth: 'standard',
        allow_slice: true,
        files: result.tables,
        chunks: result.chunks,
        partitions: result.domains,
        total_bytes: 0,
        schema_version: 1,
        built_at: new Date().toISOString(),
        elapsed_ms: result.elapsed_ms,
        rejected: 0,
        unreadable: 0,
        kind: 'database',
        dialect: dialect ?? 'unknown',
        source,
      })
      try { writeState({ withTrees: false }) } catch { /* 状态文件写失败不影响导入 */ }

      return {
        library_id: result.library_id,
        title,
        source,
        dialect: dialect ?? 'unknown',
        tables: result.tables,
        domains: result.domains,
        chunks: result.chunks,
        errors: result.errors,
        elapsed_ms: result.elapsed_ms,
      }
    },
  }))

  // ---- trkb_db_check ------------------------------------------------------
  ctx.tools.register(defineTool({
    name: 'trkb_db_check',
    description: [
      '检查本机是否装了数据库客户端（mysqldump / pg_dump），',
      '以及直连数据库需要哪些条件。在用户想直连数据库但失败时先用它排查。',
    ].join(' '),
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args, value) => [{
        type: 'text',
        text: [
          '数据库客户端检查结果：',
          `  mysqldump : ${value.mysql ?? '未安装'}`,
          `  pg_dump   : ${value.postgres ?? '未安装'}`,
          `  mysql     : ${value.mysqlClient ?? '未安装'}`,
          `  psql      : ${value.psqlClient ?? '未安装'}`,
          '',
          (value.mysql && value.postgres)
            ? '两种数据库都支持直连。'
            : '缺少的工具无法直连，但仍可以用 trkb_db_import 的 sql_text 参数贴入结构。',
        ].join('\n'),
      }],
    },
    async execute() {
      return detectClients()
    },
  }))

  log(`ready; trkb_root=${trkbRoot()}; libraries=${listLibraries().length}`)
}
