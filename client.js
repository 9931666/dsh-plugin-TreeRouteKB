/**
 * TreeRouteKB 的 Client 半：左侧栏入口 + 资料库面板。
 *
 * 面板会显示：
 *   - 每个资料库的体量、文件数、分区数
 *   - 可展开的文档树（文件夹那样点开）
 *   - 点击文件时在系统资源管理器里定位并选中它
 *
 * 数据来自 Host 侧的 Remote 服务：
 *   host.call('trkb/list')  → 库列表
 *   host.call('trkb/tree', { libraryId }) → 文档树
 */
window.__ModuleLoader__.load({
  id: '@local/tree-route-kb',
  factory(require, host) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, createContext } = React

    const PANEL_ID = 'trkb'

    /** Host 通道由 apply 注入，面板通过它读取数据。 */
    const HostContext = createContext(null)

    const styles = {
      wrap: { padding: '24px', maxWidth: 900, margin: '0 auto', fontFamily: 'inherit', fontSize: 14 },
      h1: { fontSize: 21, fontWeight: 600, margin: '0 0 6px' },
      sub: { fontSize: 13, opacity: 0.65, margin: '0 0 20px' },
      card: {
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))',
        borderRadius: 10, padding: '14px 16px', marginBottom: 12,
      },
      cardTitle: { fontSize: 14, fontWeight: 600, margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      badge: {
        fontSize: 11, padding: '1px 7px', borderRadius: 999,
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.32))',
        opacity: 0.85, fontWeight: 400,
      },
      row: { display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '3px 0', gap: 14 },
      label: { opacity: 0.6, whiteSpace: 'nowrap' },
      mono: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11.5, opacity: 0.75, wordBreak: 'break-all', textAlign: 'right',
      },
      actions: { display: 'flex', flexWrap: 'wrap', gap: 8, margin: '14px 0 4px' },
      btn: {
        fontSize: 13, padding: '7px 14px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))',
        background: 'transparent', color: 'inherit', fontFamily: 'inherit',
      },
      btnPrimary: {
        fontSize: 13, padding: '7px 14px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsh-color-accent, #4a7dff)',
        background: 'var(--dsh-color-accent, #4a7dff)', color: '#fff', fontFamily: 'inherit',
      },
      tree: {
        marginTop: 10, maxHeight: 340, overflow: 'auto',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.22))',
        borderRadius: 8, padding: '6px 4px',
      },
      treeRow: {
        display: 'flex', alignItems: 'center', gap: 5,
        fontSize: 12.5, padding: '3px 6px', borderRadius: 5,
        cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap',
      },
      caret: { width: 12, opacity: 0.55, fontSize: 10, flexShrink: 0, textAlign: 'center' },
      icon: { fontSize: 12, opacity: 0.7, flexShrink: 0 },
      empty: { textAlign: 'center', padding: '32px 16px', opacity: 0.6, fontSize: 13 },
      err: { fontSize: 12.5, color: 'var(--dsh-color-danger, #d9534f)', marginTop: 8 },
      hint: { fontSize: 12, opacity: 0.55, lineHeight: 1.7, marginTop: 10 },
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

    /** 按相对路径还原成可展开的树。 */
    function buildTree(entries) {
      const byPath = new Map()
      const roots = []
      for (const e of entries) {
        byPath.set(e.path, { ...e, children: [] })
      }
      for (const e of entries) {
        const node = byPath.get(e.path)
        const segs = e.path.split('/')
        const parentPath = segs.slice(0, -1).join('/')
        if (parentPath && byPath.has(parentPath)) {
          byPath.get(parentPath).children.push(node)
        } else {
          roots.push(node)
        }
      }
      return roots
    }

    /** 打开系统资源管理器并选中该文件。 */
    async function revealInExplorer(absolutePath) {
      // 客户端不能直接起进程；交给宿主内的能力。
      // 这里用 dsh 的 workspace 打开能力作为兜底：
      // 把绝对路径交给 host.call 由宿主处理。
      try {
        await host.call('trkb/reveal', { path: absolutePath })
        return true
      } catch {
        return false
      }
    }

    function TreeRow({ node, depth, expanded, onToggle, onOpenFile }) {
      const isDir = node.kind === 'directory'
      const isOpen = expanded.has(node.path)
      const hasChildren = isDir && node.children && node.children.length > 0

      return h(React.Fragment, null,
        h('div', {
          style: { ...styles.treeRow, paddingLeft: 6 + depth * 14 },
          onClick: () => (isDir ? onToggle(node.path) : onOpenFile(node)),
          onMouseEnter: (e) => { e.currentTarget.style.background = 'var(--dsh-color-surface-subtle, rgba(127,127,127,.12))' },
          onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent' },
          title: isDir ? node.path : `${node.path}（点击在资源管理器中打开）`,
        },
          h('span', { style: styles.caret }, isDir ? (isOpen ? '▾' : '▸') : ''),
          h('span', { style: styles.icon }, isDir ? (isOpen ? '📂' : '📁') : '📄'),
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, node.name),
        ),
        (isDir && isOpen)
          ? (node.children || []).map((child) => h(TreeRow, {
            key: child.path,
            node: child,
            depth: depth + 1,
            expanded,
            onToggle,
            onOpenFile,
          }))
          : null,
      )
    }

    function Panel() {
      const host = React.useContext(HostContext)
      const [state, setState] = useState({ loading: true })
      const [selectedId, setSelectedId] = useState(null)
      const [treeState, setTreeState] = useState({ loading: false })
      const [expanded, setExpanded] = useState(() => new Set())
      const [notice, setNotice] = useState('')

      const available = host && typeof host.call === 'function'

      const loadList = useCallback(async () => {
        if (!available) {
          setState({ loading: false, error: 'host 通道不可用（插件未挂载 Remote 服务）' })
          return
        }
        setState((s) => ({ ...s, loading: true }))
        try {
          const data = await host.call('trkb/list', {})
          const libs = Array.isArray(data.libraries) ? data.libraries : []
          setState({ loading: false, data, libraries: libs })
          if (libs.length > 0 && !selectedId) setSelectedId(libs[0].library_id)
        } catch (err) {
          setState({ loading: false, error: String(err && err.message ? err.message : err) })
        }
      }, [available, selectedId])

      useEffect(() => { loadList() }, [loadList])

      const loadTree = useCallback(async (libraryId) => {
        if (!available || !libraryId) return
        setTreeState({ loading: true })
        try {
          const data = await host.call('trkb/tree', { libraryId })
          if (!data || data.ok === false) {
            setTreeState({ loading: false, error: data?.error ?? '读取失败' })
            return
          }
          const roots = buildTree(data.entries ?? [])
          // 默认展开第一层目录
          const init = new Set()
          for (const r of roots) if (r.kind === 'directory') init.add(r.path)
          setExpanded(init)
          setTreeState({ loading: false, root: data.root, roots, truncated: data.truncated })
        } catch (err) {
          setTreeState({ loading: false, error: String(err && err.message ? err.message : err) })
        }
      }, [available])

      useEffect(() => {
        if (selectedId) loadTree(selectedId)
      }, [selectedId, loadTree])

      const onToggle = useCallback((path) => {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
      }, [])

      const onOpenFile = useCallback(async (node) => {
        const lib = (state.libraries || []).find((l) => l.library_id === selectedId)
        if (!lib) return
        const absolute = `${lib.library_path.replace(/[\\/]+$/, '')}\\${node.path.replace(/\//g, '\\')}`
        setNotice(`正在打开：${absolute}`)
        const ok = await revealInExplorer(absolute)
        setNotice(ok ? `已在资源管理器中打开：${absolute}` : `无法自动打开，路径：${absolute}`)
      }, [state.libraries, selectedId])

      const ask = useCallback((text) => {
        try {
          window.dispatchEvent(new CustomEvent('dsh:composer-draft', { detail: { text } }))
        } catch { /* 事件不支持时忽略 */ }
      }, [])

      const libraries = state.libraries ?? []
      const current = useMemo(
        () => libraries.find((l) => l.library_id === selectedId),
        [libraries, selectedId],
      )

      return h('div', { style: styles.wrap },
        h('div', { style: styles.h1 }, '树途资料库'),
        h('div', { style: styles.sub }, 'TreeRouteKB · 路由优先的本地知识导航'),

        state.loading ? h('div', { style: styles.empty }, '正在读取…') : null,
        state.error ? h('div', { style: styles.err }, `读取失败：${state.error}`) : null,

        (!state.loading && !state.error && libraries.length === 0)
          ? h('div', { style: styles.empty },
            h('div', { style: { marginBottom: 8 } }, '还没有已建索引的资料库'),
            h('div', null, '在对话里说「帮我给 D:\\资料 建一个资料库」即可开始。'),
          )
          : null,

        libraries.map((lib) => h('div', {
          key: lib.library_id,
          style: {
            ...styles.card,
            cursor: 'pointer',
            ...(lib.library_id === selectedId
              ? { borderColor: 'var(--dsh-color-accent, #4a7dff)' }
              : {}),
          },
          onClick: () => setSelectedId(lib.library_id),
        },
          h('div', { style: styles.cardTitle },
            h('span', null, lib.library_path.split(/[\\/]/).filter(Boolean).pop() || lib.library_path),
            h('span', { style: styles.badge }, lib.library_class),
            h('span', { style: styles.badge }, `${lib.files} 文件`),
            h('span', { style: styles.badge }, `${lib.partitions} 分区`),
          ),
          h('div', { style: styles.row },
            h('span', { style: styles.label }, '资料路径'),
            h('span', { style: styles.mono }, lib.library_path)),
          h('div', { style: styles.row },
            h('span', { style: styles.label }, '体量 / 片段'),
            h('span', null, `${formatBytes(lib.bytes)} / ${lib.chunks} 段`)),
        )),

        current ? h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, '文档目录'),
          treeState.loading ? h('div', { style: styles.empty }, '正在读取目录…') : null,
          treeState.error ? h('div', { style: styles.err }, treeState.error) : null,
          treeState.roots
            ? h('div', { style: styles.tree },
              treeState.roots.map((node) => h(TreeRow, {
                key: node.path,
                node,
                depth: 0,
                expanded,
                onToggle,
                onOpenFile,
              })),
            )
            : null,
          treeState.truncated
            ? h('div', { style: styles.hint }, '目录较大，只显示前 2000 项。')
            : null,
          h('div', { style: styles.hint },
            '点击文件夹展开/收起；点击文件会在系统资源管理器中定位并选中它。'),
          notice ? h('div', { style: styles.hint }, notice) : null,
        ) : null,

        h('div', { style: styles.actions },
          h('button', { style: styles.btnPrimary, onClick: () => ask('用 trkb_query 在这个资料库里查一下：') }, '查询资料'),
          h('button', { style: styles.btn, onClick: () => ask('用 trkb_init 重新整理这个资料库的索引') }, '重新整理'),
          h('button', { style: styles.btn, onClick: () => ask('帮我建一个资料库，资料目录是：') }, '新建资料库'),
          h('button', { style: styles.btn, onClick: loadList }, '刷新'),
        ),

        h('div', { style: styles.hint },
          '索引全部在 ', h('span', { style: styles.mono }, '~/.trkb/'),
          ' 下，原始资料一个字节都不会被写入。'),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 探测可用的 host 通道。
        // 不把 'remote.trkb' 写进 inject：一旦 Host 侧注册失败，
        // 整个客户端插件会一直挂起，连面板都渲染不出来。
        // 这里改为运行时探测，取不到时面板给出明确提示。
        const probe = () => {
          for (const key of ['remote.trkb', 'remote', 'host']) {
            try {
              const v = ctx.get(key)
              if (v && typeof v.call === 'function') return v
            } catch { /* 取不到就试下一个 */ }
          }
          return null
        }

        const disposers = []

        disposers.push(ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          label: () => '树途资料库',
        }, PanelIcon))

        // 面板每次渲染时重新探测，避免在 Host 服务晚到的情况下固化成空
        const Wrapped = function TrkbPanelRoot() {
          return h(HostContext.Provider, { value: probe() }, h(Panel))
        }
        disposers.push(ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, Wrapped))

        return () => {
          for (const d of disposers) {
            try { if (typeof d === 'function') d() } catch { /* 已释放 */ }
          }
        }
      },
    }
  },
})
