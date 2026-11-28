/**
 * TreeRouteKB 的 Client 半：左侧栏入口 + 资料库面板。
 *
 * 这个面板只做一件事：让用户一眼看到「我有哪几个资料库、路径在哪、
 * 里面有哪些文件」。它不是工作区，只是查看面板。
 *
 * 数据来源：Host 侧注册的两个只读 HTTP 路由
 *   GET /trkb/state.json       库列表 + 每个库的目录树
 *   GET /trkb/reveal?path=...  在系统资源管理器中定位文件
 * 走普通 fetch，不依赖 Client↔Host 的私有 RPC 通道。
 */
window.__ModuleLoader__.load({
  id: '@local/tree-route-kb',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo } = React

    const PANEL_ID = 'trkb'
    const STATE_URL = '/trkb/state.json'
    const REVEAL_URL = '/trkb/reveal'

    const styles = {
      wrap: { padding: '28px 32px', maxWidth: 1280, margin: 0, fontFamily: 'inherit', fontSize: 14 },
      columns: { display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' },
      colLeft: { flex: '1 1 380px', minWidth: 320, maxWidth: 460 },
      colRight: { flex: '2 1 460px', minWidth: 320 },
      h1: { fontSize: 21, fontWeight: 600, margin: '0 0 6px' },
      sub: { fontSize: 13, opacity: 0.65, margin: '0 0 20px' },
      card: {
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))',
        borderRadius: 10, padding: '14px 16px', marginBottom: 12,
      },
      cardActive: { borderColor: 'var(--dsh-color-accent, #4a7dff)' },
      cardTitle: { fontSize: 14.5, fontWeight: 600, margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      badge: {
        fontSize: 11, padding: '1px 7px', borderRadius: 999,
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.32))',
        opacity: 0.85, fontWeight: 400,
      },
      row: { display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '3px 0', gap: 14 },
      label: { opacity: 0.6, whiteSpace: 'nowrap' },
      mono: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11.5, opacity: 0.78, wordBreak: 'break-all', textAlign: 'right',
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
        marginTop: 10, maxHeight: 520, overflow: 'auto',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.22))',
        borderRadius: 8, padding: '6px 4px',
      },
      treeRow: {
        display: 'flex', alignItems: 'center', gap: 5,
        fontSize: 12.5, padding: '3px 6px', borderRadius: 5,
        cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap',
      },
      caret: { width: 12, opacity: 0.55, fontSize: 10, flexShrink: 0, textAlign: 'center' },
      icon: { fontSize: 12, opacity: 0.75, flexShrink: 0, width: 15 },
      empty: { textAlign: 'center', padding: '32px 16px', opacity: 0.6, fontSize: 13, lineHeight: 1.9 },
      err: { fontSize: 12.5, color: 'var(--dsh-color-danger, #d9534f)', marginTop: 8, lineHeight: 1.7 },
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

    function TreeRow({ node, depth, expanded, onToggle, onOpenFile }) {
      const isDir = node.kind === 'directory'
      const isOpen = expanded.has(node.path)

      return h(React.Fragment, null,
        h('div', {
          style: { ...styles.treeRow, paddingLeft: 6 + depth * 15 },
          onClick: () => (isDir ? onToggle(node.path) : onOpenFile(node)),
          onMouseEnter: (e) => { e.currentTarget.style.background = 'var(--dsh-color-surface-subtle, rgba(127,127,127,.13))' },
          onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent' },
          title: isDir ? node.path : `${node.path} — 点击在资源管理器中打开`,
        },
          h('span', { style: styles.caret }, isDir ? (isOpen ? '▾' : '▸') : ''),
          h('span', { style: styles.icon }, isDir ? (isOpen ? '📂' : '📁') : '📄'),
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, node.name),
        ),
        (isDir && isOpen)
          ? (node.children || []).map((child) => h(TreeRow, {
            key: child.path, node: child, depth: depth + 1, expanded, onToggle, onOpenFile,
          }))
          : null,
      )
    }

    function Panel() {
      const [state, setState] = useState({ loading: true })
      const [selectedId, setSelectedId] = useState(null)
      const [expanded, setExpanded] = useState(() => new Set())
      const [notice, setNotice] = useState('')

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

      const onToggle = useCallback((path) => {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
      }, [])

      const libraries = state.libraries ?? []

      // 首次拿到库列表时，默认展开所有顶层目录
      useEffect(() => {
        if (!libraries.length) return
        setExpanded((prev) => {
          if (prev.size > 0) return prev
          const init = new Set()
          for (const lib of libraries) {
            for (const e of lib.entries ?? []) {
              if (e.depth === 0 && e.kind === 'directory') init.add(e.path)
            }
          }
          return init
        })
      }, [libraries])

      const current = useMemo(
        () => libraries.find((l) => l.library_id === selectedId),
        [libraries, selectedId],
      )

      /** 当前库的树（从 state.json 里带出来，无需额外请求）。 */
      const roots = useMemo(() => {
        if (!current) return []
        return buildTree(current.entries ?? [])
      }, [current])

      const onOpenFile = useCallback(async (node) => {
        if (!current) return
        const sepChar = current.library_path.includes('\\') ? '\\' : '/'
        const absolute = `${current.library_path.replace(/[\\/]+$/, '')}${sepChar}${node.path.split('/').join(sepChar)}`
        setNotice('正在打开…')
        try {
          const res = await fetch(`${REVEAL_URL}?path=${encodeURIComponent(absolute)}`)
          const data = await res.json()
          setNotice(data?.ok
            ? `已在资源管理器中打开：${absolute}`
            : `打开失败：${data?.error ?? '未知原因'}（路径：${absolute}）`)
        } catch (err) {
          setNotice(`打开失败：${String(err?.message ?? err)}（路径：${absolute}）`)
        }
      }, [current])

      const ask = useCallback((text) => {
        try {
          window.dispatchEvent(new CustomEvent('dsh:composer-draft', { detail: { text } }))
        } catch { /* 事件不支持时忽略 */ }
      }, [])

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

        h('div', { style: styles.columns },
          // 左栏：资料库列表
          h('div', { style: styles.colLeft },
            libraries.map((lib) => h('div', {
              key: lib.library_id,
              style: { ...styles.card, cursor: 'pointer', ...(lib.library_id === selectedId ? styles.cardActive : {}) },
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
              h('div', { style: styles.row },
                h('span', { style: styles.label }, '建库时间'),
                h('span', null, formatTime(lib.built_at))),
            )),
          ),

          // 右栏：当前库的文档树
          h('div', { style: styles.colRight },
            current
              ? h('div', { style: { ...styles.card, marginBottom: 0 } },
                h('div', { style: styles.cardTitle },
                  h('span', null, '文档目录'),
                  h('span', { style: styles.badge },
                    current.library_path.split(/[\\/]/).filter(Boolean).pop() || ''),
                ),
                h('div', { style: styles.tree },
                  roots.map((node) => h(TreeRow, {
                    key: node.path, node, depth: 0, expanded, onToggle, onOpenFile,
                  })),
                ),
                current.truncated ? h('div', { style: styles.hint }, '目录较大，只显示前 3000 项。') : null,
                h('div', { style: styles.hint }, '点击文件夹展开/收起；点击文件会在系统资源管理器中定位并选中它。'),
                notice ? h('div', { style: styles.hint }, notice) : null,
              )
              : h('div', { style: styles.empty }, '选择左侧的资料库查看文档'),
          ),
        ),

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
        const disposers = []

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
          for (const d of disposers) {
            try { if (typeof d === 'function') d() } catch { /* 已释放 */ }
          }
        }
      },
    }
  },
})
