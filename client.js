/**
 * TreeRouteKB 的 Client 半：左侧栏入口 + 资料库面板。
 *
 * 面板定位：用户在这里**查看**自己有哪些资料库、每个库存了什么，
 * 不做实际工作（建库/查询等操作都通过对话完成）。
 *
 * 数据来源：Host 注册的只读 HTTP 路由
 *   GET /trkb/state.json             库列表 + 每个库的目录树 + 文件摘要
 *   GET /trkb/reveal?path=...        在系统资源管理器中定位文件
 *   GET /trkb/file?path=...&limit=..  读取文件内容用于预览
 */
window.__ModuleLoader__.load({
  id: '@y9931666/dsh-plugin-treeroute-kb',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef } = React

    const PANEL_ID = 'trkb'
    const STATE_URL = '/trkb/state.json'
    const REVEAL_URL = '/trkb/reveal'

    const styles = {
      // 根容器撑满可用高度、自己内部滚动。
      //
      // 踩过的坑：原来没有高度约束，面板内容一长就整页滚，
      // 而左栏库列表和右栏树各自还有 maxHeight —— 于是出现两层滚动条，
      // 外层滚到底也看不到被内层夹住的部分，用户觉得"到不了底下"。
      // 现在改成：外层固定视口高度、只在内容区滚动，左右两栏各自独立滚动。
      wrap: {
        padding: '22px 30px 18px', maxWidth: 1400, margin: 0, fontFamily: 'inherit', fontSize: 14,
        height: '100%', display: 'flex', flexDirection: 'column',
        boxSizing: 'border-box', minHeight: 0, overflow: 'hidden',
      },
      header: { marginBottom: 14, flexShrink: 0 },
      // 左右两栏的容器：占据剩余高度，两栏各自滚动
      body: {
        display: 'flex', gap: 18, alignItems: 'stretch', flexWrap: 'nowrap',
        flex: '1 1 auto', minHeight: 0, overflow: 'hidden',
      },
      // 底部操作与说明固定在最下方，不随内容滚走
      footer: { flexShrink: 0, paddingTop: 10 },
      h1: { fontSize: 21, fontWeight: 600, margin: '0 0 5px' },
      sub: { fontSize: 13, opacity: 0.62 },
      statsBar: { display: 'flex', gap: 22, marginTop: 12, flexWrap: 'wrap' },
      stat: { display: 'flex', flexDirection: 'column', gap: 2 },
      statValue: { fontSize: 18, fontWeight: 600, lineHeight: 1.2 },
      statLabel: { fontSize: 11.5, opacity: 0.55 },

      columns: { display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' },
      // 左栏：库列表自己滚动（库多的时候不至于把按钮挤出去）
      colLeft: {
        flex: '1 1 320px', minWidth: 300, maxWidth: 420,
        height: '100%', overflowY: 'auto', overflowX: 'hidden', paddingRight: 4,
      },
      // 右栏：树 + 预览组成的纵向流，整体滚动
      colRight: {
        flex: '2.4 1 480px', minWidth: 340,
        height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0,
      },

      card: {
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.26))',
        borderRadius: 10, padding: '14px 16px', marginBottom: 11,
      },
      cardActive: {
        borderColor: 'var(--dsh-color-accent, #4a7dff)',
        boxShadow: 'inset 3px 0 0 var(--dsh-color-accent, #4a7dff)',
      },
      cardTitle: { fontSize: 14.5, fontWeight: 600, margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' },
      badge: {
        fontSize: 11, padding: '1px 7px', borderRadius: 999,
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.3))',
        opacity: 0.8, fontWeight: 400,
      },
      badgeAccent: {
        fontSize: 11, padding: '1px 7px', borderRadius: 999,
        border: '1px solid var(--dsh-color-accent, #4a7dff)',
        color: 'var(--dsh-color-accent, #4a7dff)', fontWeight: 400,
      },
      row: { display: 'flex', justifyContent: 'space-between', fontSize: 12.5, padding: '2.5px 0', gap: 14 },
      label: { opacity: 0.55, whiteSpace: 'nowrap' },
      mono: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11, opacity: 0.72, wordBreak: 'break-all', textAlign: 'right',
      },

      toolbar: { display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' },
      input: {
        flex: '1 1 200px', minWidth: 160, fontSize: 13, padding: '7px 11px',
        borderRadius: 8, fontFamily: 'inherit',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.3))',
        background: 'transparent', color: 'inherit', outline: 'none',
      },
      btn: {
        fontSize: 12.5, padding: '6px 12px', borderRadius: 7, cursor: 'pointer',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))',
        background: 'transparent', color: 'inherit', fontFamily: 'inherit', whiteSpace: 'nowrap',
      },
      btnPrimary: {
        fontSize: 13, padding: '7px 15px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsh-color-accent, #4a7dff)',
        background: 'var(--dsh-color-accent, #4a7dff)', color: '#fff', fontFamily: 'inherit',
      },

      // 树区：弹性占满右栏剩余高度，自己滚动。
      // 不再写死 430px —— 窗口小的时候固定高度会把预览框挤出视口，
      // 窗口大的时候又浪费一半空间。
      tree: {
        flex: '1 1 auto', minHeight: 120, overflow: 'auto',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.2))',
        borderRadius: 8, padding: '5px 3px',
      },
      treeRow: {
        display: 'flex', alignItems: 'center', gap: 5,
        fontSize: 12.5, padding: '3px 6px', borderRadius: 5,
        cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap',
      },
      caret: { width: 12, opacity: 0.5, fontSize: 10, flexShrink: 0, textAlign: 'center' },
      icon: { fontSize: 12, opacity: 0.72, flexShrink: 0, width: 15 },
      sizeHint: { fontSize: 10.5, opacity: 0.4, marginLeft: 'auto', paddingLeft: 10 },

      // 预览框：固定在树下面，最多占右栏一半高度，自己滚动。
      // 用 maxHeight 而不是写死 300px：小窗口下不会把树挤没，大窗口下够读。
      preview: {
        marginTop: 12, border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.24))',
        borderRadius: 9, overflow: 'hidden', flexShrink: 0,
        display: 'flex', flexDirection: 'column', maxHeight: '48%', minHeight: 0,
      },
      previewHead: {
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10,
        padding: '9px 13px', flexWrap: 'wrap', flexShrink: 0,
        background: 'var(--dsh-color-surface-subtle, rgba(127,127,127,.06))',
        borderBottom: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.18))',
      },
      previewName: { fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all' },
      previewBody: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 12, lineHeight: 1.75, padding: '12px 14px',
        flex: '1 1 auto', minHeight: 0, overflow: 'auto',
        whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      },

      empty: { textAlign: 'center', padding: '34px 16px', opacity: 0.55, fontSize: 13, lineHeight: 1.9 },
      err: { fontSize: 12.5, color: 'var(--dsh-color-danger, #d9534f)', marginTop: 8, lineHeight: 1.7 },
      hint: { fontSize: 11.5, opacity: 0.5, lineHeight: 1.7, marginTop: 9 },
    }

    /** 侧边栏入口图标：一棵带分支的树。 */
    function PanelIcon(props) {
      const size = props.size || 18
      const active = props.active
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size,
        fill: 'none', stroke: 'currentColor',
        strokeWidth: active ? 2 : 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block' },
      },
        h('path', { d: 'M12 21V12' }),
        h('path', { d: 'M12 12 5 8' }),
        h('path', { d: 'M12 12l7-4' }),
        h('circle', { cx: 12, cy: 12, r: 1.6, fill: 'currentColor' }),
        h('circle', { cx: 12, cy: 4.5, r: 2.2 }),
        h('circle', { cx: 5, cy: 8, r: 1.8 }),
        h('circle', { cx: 19, cy: 8, r: 1.8 }),
        h('circle', { cx: 12, cy: 21, r: 1.8 }),
      )
    }

    function formatBytes(bytes) {
      if (!bytes || bytes <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let v = bytes
      let i = 0
      while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
      return `${v.toFixed(v >= 10 || i === 0 ? 0 : 2)} ${units[i]}`
    }

    function formatTime(iso) {
      if (!iso) return '—'
      try {
        const d = new Date(iso)
        const p = (n) => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
      } catch {
        return iso
      }
    }

    /** 把扁平的相对路径列表还原成树。 */
    function buildTree(entries) {
      const byPath = new Map()
      const roots = []
      for (const e of entries) byPath.set(e.path, { ...e, children: [] })
      for (const e of entries) {
        const node = byPath.get(e.path)
        const segs = e.path.split('/')
        const parentPath = segs.slice(0, -1).join('/')
        if (parentPath && byPath.has(parentPath)) byPath.get(parentPath).children.push(node)
        else roots.push(node)
      }
      return roots
    }

    /** 按文件名过滤目录树，保留命中项的祖先路径。 */
    function filterTree(roots, keyword) {
      const kw = keyword.trim().toLowerCase()
      if (!kw) return roots

      function walk(nodes) {
        const out = []
        for (const node of nodes) {
          const selfHit = node.name.toLowerCase().includes(kw)
          const kids = node.children ? walk(node.children) : []
          if (selfHit || kids.length > 0) {
            out.push({ ...node, children: kids.length > 0 ? kids : node.children })
          }
        }
        return out
      }
      return walk(roots)
    }

    /** 收集所有命中关键词的目录路径，用于自动展开。 */
    function collectAncestors(roots, keyword) {
      const kw = keyword.trim().toLowerCase()
      const set = new Set()
      if (!kw) return set
      function walk(nodes, trail) {
        for (const node of nodes) {
          if (node.name.toLowerCase().includes(kw)) {
            for (const t of trail) set.add(t)
          }
          if (node.children) walk(node.children, [...trail, node.path])
        }
      }
      walk(roots, [])
      return set
    }

    /**
     * 叶子节点的图标与类型标签。
     *
     * 数据库地图里，「表」「视图」「存储过程」名字上完全看不出区别。
     * 不区分的话，用户看到名下挂着 v_customer_orders，
     * 会以为那也是一张表（或以为只是演示文稿）。这里显式标出来。
     */
    const OBJECT_KIND = {
      table: { icon: '🗃', label: '表', color: 'var(--dsh-color-accent, #4a7dff)' },
      view: { icon: '👁', label: '视图', color: 'var(--dsh-color-info, #3aa6a0)' },
      routine: { icon: '⚙', label: '函数', color: 'var(--dsh-color-warning, #c8862a)' },
    }

    function TreeRow({ node, depth, expanded, onToggle, onOpenFile, onPreview, previewPath }) {
      const isDir = node.kind === 'directory'
      const isOpen = expanded.has(node.path)
      const isPreviewing = previewPath === node.path
      const objKind = OBJECT_KIND[node.objectKind] ?? null

      return h(React.Fragment, null,
        h('div', {
          style: {
            ...styles.treeRow,
            paddingLeft: 6 + depth * 15,
            ...(isPreviewing ? { background: 'var(--dsh-color-surface-subtle, rgba(74,125,255,.16))' } : {}),
          },
          onClick: () => (isDir ? onToggle(node.path) : onPreview(node)),
          onDoubleClick: () => { if (!isDir) onOpenFile(node) },
          onMouseEnter: (e) => {
            if (!isPreviewing) e.currentTarget.style.background = 'var(--dsh-color-surface-subtle, rgba(127,127,127,.12))'
          },
          onMouseLeave: (e) => {
            if (!isPreviewing) e.currentTarget.style.background = 'transparent'
          },
          title: isDir
            ? node.path
            : `${node.path}${objKind ? `　（${objKind.label}）` : ''}\n单击预览 · 双击在资源管理器中打开`,
        },
          h('span', { style: styles.caret }, isDir ? (isOpen ? '▾' : '▸') : ''),
          h('span', { style: styles.icon }, isDir ? (isOpen ? '📂' : '📁') : (objKind?.icon ?? '📄')),
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, node.name),
          objKind ? h('span', {
            style: {
              fontSize: 10, padding: '0 5px', borderRadius: 4, marginLeft: 6,
              color: objKind.color, border: `1px solid ${objKind.color}`,
              opacity: 0.8, flexShrink: 0, lineHeight: '15px',
            },
          }, objKind.label) : null,
          (!isDir && node.size) ? h('span', { style: styles.sizeHint }, formatBytes(node.size)) : null,
        ),
        (isDir && isOpen)
          ? (node.children || []).map((child) => h(TreeRow, {
            key: child.path, node: child, depth: depth + 1,
            expanded, onToggle, onOpenFile, onPreview, previewPath,
          }))
          : null,
      )
    }

    /**
     * Client 的 ctx。组件拿不到 apply 的参数，用模块级变量传一次。
     * 只用于可选服务（目录选择器），拿不到时有降级路径。
     */
    let clientCtx = null

    function Panel() {
      const [state, setState] = useState({ loading: true })
      const [selectedId, setSelectedId] = useState(null)
      const [expanded, setExpanded] = useState(() => new Set())
      const [notice, setNotice] = useState('')
      const [keyword, setKeyword] = useState('')
      const [preview, setPreview] = useState(null)
      // 长操作的忙碌标记：'pick' | 'build' | 'rebuild' | ''
      const [busy, setBusy] = useState('')
      const treeRef = useRef(null)

      const loadList = useCallback(async () => {
        setState((s) => ({ ...s, loading: true, error: undefined }))
        try {
          const res = await fetch(STATE_URL, { cache: 'no-store' })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const data = await res.json()
          const libs = Array.isArray(data?.libraries) ? data.libraries : []
          setState({ loading: false, data, libraries: libs })
          if (libs.length > 0) setSelectedId((prev) => prev ?? libs[0].library_id)
        } catch (err) {
          setState({ loading: false, error: String(err?.message ?? err) })
        }
      }, [])

      useEffect(() => { loadList() }, [loadList])

      const libraries = state.libraries ?? []

      // 首次拿到库列表时，默认展开所有顶层目录
      useEffect(() => {
        if (!libraries.length) return
        setExpanded((prev) => {
          if (prev.size > 0) return prev
          const init = new Set()
          for (const e of libraries[0].entries ?? []) {
            if (e.depth === 0 && e.kind === 'directory') init.add(e.path)
          }
          return init
        })
      }, [libraries])

      const current = useMemo(
        () => libraries.find((l) => l.library_id === selectedId),
        [libraries, selectedId],
      )

      /** 当前库的完整树（只算一次）。 */
      const fullRoots = useMemo(
        () => (current ? buildTree(current.entries ?? []) : []),
        [current],
      )

      /** 关键词过滤后的树。 */
      const shownRoots = useMemo(
        () => filterTree(fullRoots, keyword),
        [fullRoots, keyword],
      )

      /** 搜索时自动展开所有命中项的祖先目录。 */
      useEffect(() => {
        if (!keyword.trim() || !current) return
        const ancestors = collectAncestors(fullRoots, keyword)
        if (ancestors.size > 0) setExpanded(ancestors)
      }, [keyword, fullRoots, current])

      const allStats = useMemo(() => {
        let files = 0
        let bytes = 0
        let chunks = 0
        let dbCount = 0
        let tableCount = 0
        for (const l of libraries) {
          chunks += l.chunks ?? 0
          if (l.kind === 'database') {
            dbCount += 1
            tableCount += l.files ?? 0
          } else {
            files += l.files ?? 0
            bytes += l.bytes ?? 0
          }
        }
        return { files, bytes, chunks, count: libraries.length, dbCount, tableCount }
      }, [libraries])

      const onToggle = useCallback((path) => {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
      }, [])

      /** 单击：预览文件内容。 */
      const onPreview = useCallback(async (node) => {
        if (!current) return
        const sepChar = current.library_path.includes('\\') ? '\\' : '/'
        const absolute = `${current.library_path.replace(/[\\/]+$/, '')}${sepChar}${node.path.split('/').join(sepChar)}`
        setPreview({ path: node.path, name: node.name, loading: true })
        try {
          const res = await fetch(`/trkb/file?path=${encodeURIComponent(absolute)}&limit=4000`)
          const data = await res.json()
          setPreview({
            path: node.path,
            name: node.name,
            loading: false,
            text: data?.text ?? '',
            truncated: data?.truncated ?? false,
            error: data?.error,
          })
        } catch (err) {
          setPreview({ path: node.path, name: node.name, loading: false, error: String(err?.message ?? err) })
        }
      }, [current])

      /** 双击：在资源管理器打开。 */
      const onOpenFile = useCallback(async (node) => {
        if (!current) return
        const sepChar = current.library_path.includes('\\') ? '\\' : '/'
        const absolute = `${current.library_path.replace(/[\\/]+$/, '')}${sepChar}${node.path.split('/').join(sepChar)}`
        setNotice('正在打开…')
        try {
          const res = await fetch(`${REVEAL_URL}?path=${encodeURIComponent(absolute)}`)
          const data = await res.json()
          setNotice(data?.ok
            ? `已在资源管理器中打开：${node.path}`
            : `打开失败：${data?.error ?? '未知原因'}`)
        } catch (err) {
          setNotice(`打开失败：${String(err?.message ?? err)}`)
        }
      }, [current])

      /**
       * 把一个查询指令放进剪贴板，并给出明确反馈。
       *
       * 为什么不直接"发到对话里"：Client 半没有可写输入框的通道
       *（layout / sessions / 事件都查过，没有草稿写入能力）。
       * 与其 dispatch 一个没人监听的事件假装成功，不如给一个确定能用的结果：
       * 复制到剪贴板 + 告诉用户粘到哪儿。
       */
      const ask = useCallback(async (text) => {
        try {
          await navigator.clipboard.writeText(text)
          setNotice(`已复制到剪贴板，粘到对话里即可：${text}`)
        } catch {
          setNotice(`请手动在对话里输入：${text}`)
        }
      }, [])

      // 目录选择器：优先用宿主的原生选择器，拿不到就让用户手输路径。
      const pickDirectory = useCallback(async () => {
        try {
          const ui = clientCtx && typeof clientCtx.get === 'function'
            ? clientCtx.get('uiWorkspace')
            : null
          if (ui && typeof ui.pickDirectory === 'function') {
            return await ui.pickDirectory()
          }
        } catch { /* 拿不到就走手输 */ }
        return null
      }, [])

      const post = useCallback(async (url, payload) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
        })
        let data = null
        try { data = await res.json() } catch { /* 非 JSON 响应 */ }
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error ?? `HTTP ${res.status}`)
        }
        return data
      }, [])

      /** 新建资料库：选目录 → 建索引 → 刷新列表。 */
      const onCreateLibrary = useCallback(async () => {
        setBusy('pick')
        setNotice('')
        try {
          let dir = await pickDirectory()
          if (!dir) {
            // 没有原生选择器时，让用户自己贴路径（不静默失败）
            dir = window.prompt('输入要建立索引的资料目录（绝对路径）：', '')
            if (!dir) { setBusy(''); return }
          }
          setBusy('build')
          setNotice(`正在为 ${dir} 建立索引…`)
          const data = await post('/trkb/build', { path: dir, depth: 'standard' })
          setNotice(`建库完成：${data.files} 个文件 / ${data.partitions} 个分区`
            + `（${data.elapsed_ms} ms）`)
          await loadList()
        } catch (err) {
          setNotice(`建库失败：${String(err?.message ?? err)}`)
        } finally {
          setBusy('')
        }
      }, [pickDirectory, post, loadList])

      /** 重新整理当前库的索引。 */
      const onRebuild = useCallback(async () => {
        if (!current) { setNotice('先在左边选一个资料库'); return }
        setBusy('rebuild')
        setNotice('')
        try {
          setNotice(`正在重建「${current.library_path}」的索引…`)
          const data = await post('/trkb/rebuild', { library_id: current.library_id })
          setNotice(`重建完成：${data.files} 个文件 / ${data.partitions} 个分区`
            + `（${data.elapsed_ms} ms）`)
          await loadList()
        } catch (err) {
          setNotice(`重建失败：${String(err?.message ?? err)}`)
        } finally {
          setBusy('')
        }
      }, [current, post, loadList])

      return h('div', { style: styles.wrap },
        // ---- 顶部标题与全局统计 ----
        h('div', { style: styles.header },
          h('div', { style: styles.h1 }, '树途资料库'),
          h('div', { style: styles.sub }, 'TreeRouteKB · 路由优先的本地知识导航'),
          (libraries.length > 0) ? h('div', { style: styles.statsBar },
            h('div', { style: styles.stat },
              h('span', { style: styles.statValue }, String(allStats.count)),
              h('span', { style: styles.statLabel }, '资料库')),
            allStats.dbCount > 0 ? h('div', { style: styles.stat },
              h('span', { style: styles.statValue }, String(allStats.tableCount)),
              h('span', { style: styles.statLabel }, '数据表')) : null,
            allStats.files > 0 ? h('div', { style: styles.stat },
              h('span', { style: styles.statValue }, String(allStats.files)),
              h('span', { style: styles.statLabel }, '文件')) : null,
            allStats.bytes > 0 ? h('div', { style: styles.stat },
              h('span', { style: styles.statValue }, formatBytes(allStats.bytes)),
              h('span', { style: styles.statLabel }, '资料总量')) : null,
            h('div', { style: styles.stat },
              h('span', { style: styles.statValue }, String(allStats.chunks)),
              h('span', { style: styles.statLabel }, '检索片段')),
          ) : null,
        ),

        state.loading ? h('div', { style: styles.empty }, '正在读取…') : null,
        state.error ? h('div', { style: styles.err }, `读取失败：${state.error}`) : null,

        (!state.loading && !state.error && libraries.length === 0)
          ? h('div', { style: styles.empty },
            h('div', { style: { marginBottom: 8 } }, '还没有已建索引的资料库'),
            h('div', null, '在对话里说「帮我给 D:\\资料 建一个资料库」即可开始。'),
          )
          : null,

        libraries.length > 0 ? h('div', { style: styles.body },
          // ---- 左栏：资料库列表 ----
          h('div', { style: styles.colLeft },
            libraries.map((lib) => {
              const isDb = lib.kind === 'database'
              const displayName = isDb
                ? String(lib.library_path ?? '').replace(/^数据库[：:]/, '')
                : (lib.library_path.split(/[\\/]/).filter(Boolean).pop() || lib.library_path)

              return h('div', {
                key: lib.library_id,
                style: {
                  ...styles.card,
                  // 左栏是滚动容器，卡片不能被压缩：库一多会被挤成一条线
                  flexShrink: 0,
                  cursor: 'pointer',
                  ...(lib.library_id === selectedId ? styles.cardActive : {}),
                },
                onClick: () => { setSelectedId(lib.library_id); setPreview(null); setKeyword('') },
              },
                h('div', { style: styles.cardTitle },
                  h('span', { style: { display: 'flex', alignItems: 'center', gap: 5 } },
                    h('span', null, isDb ? '🗄' : '📁'),
                    displayName,
                  ),
                  h('span', { style: lib.library_id === selectedId ? styles.badgeAccent : styles.badge },
                    isDb ? '数据库' : '文件'),
                  isDb && lib.dialect
                    ? h('span', { style: styles.badge }, lib.dialect)
                    : null,
                ),
                h('div', { style: styles.row },
                  h('span', { style: styles.label }, isDb ? '表 / 域' : '文件 / 分区'),
                  h('span', null, `${lib.files} / ${lib.partitions}`)),
                h('div', { style: styles.row },
                  h('span', { style: styles.label }, isDb ? '视图与函数' : '体量 / 片段'),
                  isDb
                    ? h('span', null, String(Math.max(0, lib.chunks - lib.files)))
                    : h('span', null, `${formatBytes(lib.bytes)} / ${lib.chunks}`)),
                h('div', { style: styles.row },
                  h('span', { style: styles.label }, isDb ? '导入方式' : '建库时间'),
                  h('span', null, isDb
                    ? (lib.source === 'connection' ? '直连拉取' : '贴入 DDL')
                    : formatTime(lib.built_at))),
                h('div', { style: { ...styles.row, marginTop: 3 } },
                  h('span', { style: styles.label }, isDb ? '来源' : '路径'),
                  h('span', { style: styles.mono }, lib.library_path)),
              )
            }),
          ),

          // ---- 右栏：文档树 + 预览 ----
          h('div', { style: styles.colRight },
            current ? h('div', {
              style: {
                ...styles.card, marginBottom: 0,
                // 这张卡片是右栏唯一的子元素，要撑满并让内部弹性分配高度
                flex: '1 1 auto', display: 'flex', flexDirection: 'column', minHeight: 0,
              },
            },
              h('div', { style: styles.toolbar },
                h('input', {
                  style: styles.input,
                  placeholder: '筛选文件名…',
                  value: keyword,
                  onChange: (e) => setKeyword(e.target.value),
                }),
                keyword ? h('button', {
                  style: styles.btn,
                  onClick: () => setKeyword(''),
                }, '清除') : null,
                h('button', {
                  style: styles.btn,
                  onClick: () => {
                    // 全部展开 / 全部收起
                    const all = new Set()
                    const walk = (nodes) => {
                      for (const n of nodes) {
                        if (n.kind === 'directory') { all.add(n.path); if (n.children) walk(n.children) }
                      }
                    }
                    walk(fullRoots)
                    setExpanded((prev) => (prev.size >= all.size ? new Set() : all))
                  },
                }, expanded.size > 0 ? '全部收起' : '全部展开'),
                h('button', {
                  style: styles.btnPrimary,
                  onClick: () => {
                    const name = current.kind === 'database'
                      ? String(current.library_path ?? '').replace(/^数据库[：:]/, '')
                      : (current.library_path.split(/[\\/]/).filter(Boolean).pop() || '')
                    ask(`用 trkb_query 在「${name}」里查：`)
                  },
                }, '去对话中查询'),
              ),

              h('div', { style: styles.tree, ref: treeRef },
                shownRoots.length > 0
                  ? shownRoots.map((node) => h(TreeRow, {
                    key: node.path, node, depth: 0, expanded,
                    onToggle, onOpenFile, onPreview, previewPath: preview?.path,
                  }))
                  : h('div', { style: styles.empty }, keyword ? '没有匹配的文件' : '这个资料库是空的'),
              ),

              h('div', { style: styles.hint },
                '单击文件预览内容 · 双击在资源管理器中定位 · 点击文件夹展开收起'),

              // ---- 文件预览 ----
              preview ? h('div', { style: styles.preview },
                h('div', { style: styles.previewHead },
                  h('span', { style: styles.previewName }, preview.name),
                  h('div', { style: { display: 'flex', gap: 7 } },
                    h('button', {
                      style: styles.btn,
                      onClick: () => onOpenFile({ path: preview.path }),
                    }, '在资源管理器打开'),
                    h('button', {
                      style: styles.btn,
                      onClick: () => setPreview(null),
                    }, '关闭'),
                  ),
                ),
                preview.loading
                  ? h('div', { style: { ...styles.empty, padding: '18px' } }, '读取中…')
                  : preview.error
                    ? h('div', { style: { ...styles.err, padding: '12px 14px' } }, preview.error)
                    : h('div', { style: styles.previewBody },
                      preview.text || '（空文件）',
                      preview.truncated ? '\n\n… 内容过长，仅显示前 4000 字符' : '',
                    ),
              ) : null,

              // 提示语固定在树下面，不参与滚动
              notice ? h('div', { style: { ...styles.hint, flexShrink: 0 } }, notice) : null,
            ) : h('div', { style: styles.empty }, '选择左侧的资料库查看文件'),
          ),
        ) : null,

        // ---- 底部操作（固定，不随内容滚走）----
        //
        // 注意：这块**始终显示**，不能只在"有库"时才渲染。
        // 之前写成 libraries.length > 0 ? ... : null，结果一个库都没有时
        // 连"新建资料库"的入口都不见了——用户没有库，也就永远建不了库。
        h('div', { style: styles.footer },
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('button', {
              style: busy ? { ...styles.btn, opacity: 0.5, cursor: 'not-allowed' } : styles.btn,
              disabled: Boolean(busy),
              onClick: onCreateLibrary,
            }, busy === 'pick' ? '选择目录…' : busy === 'build' ? '建库中…' : '新建资料库'),
            h('button', {
              style: current && !busy ? styles.btn : { ...styles.btn, opacity: 0.5, cursor: 'not-allowed' },
              disabled: Boolean(busy) || !current,
              onClick: onRebuild,
            }, busy === 'rebuild' ? '重建中…' : '重新整理索引'),
            h('button', { style: styles.btn, onClick: loadList }, '刷新状态'),
          ),
          h('div', { style: styles.hint },
            '索引全部在 ', h('span', { style: styles.mono }, '~/.trkb/'),
            ' 下，原始资料一个字节都不会被写入。'),
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const disposers = []

        // 把 ctx 交给 Panel 用（只为可选服务：目录选择器）
        clientCtx = ctx

        disposers.push(ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          label: () => '树途资料库',
        }, PanelIcon))

        disposers.push(ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, Panel))

        return () => {
          clientCtx = null
          for (const d of disposers) {
            try { if (typeof d === 'function') d() } catch { /* 已释放 */ }
          }
        }
      },
    }
  },
})
