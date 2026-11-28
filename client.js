/**
 * TreeRouteKB 的 Client 半：左侧栏入口 + 主面板。
 *
 * 设计约定（来自用户要求）：
 *   - 左侧栏放一个入口，用户主要在这里查看知识库状态
 *   - 「更换知识库 / 添加知识库 / 重新整理」这类操作，
 *     面板只负责发起，真正执行落到与 AI 的对话里
 *
 * 因此面板是「查看 + 发起」的入口，不做数据写入。
 */
window.__ModuleLoader__.load({
  id: '@local/tree-route-kb',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, createContext } = React

    const PANEL_ID = 'trkb'

    /** 面板需要的 host 通道，由 apply 注入。 */
    const HostContext = createContext(null)

    /** 通过 host.call 读取库状态。 */
    async function fetchStatus(host) {
      if (!host || typeof host.call !== 'function') {
        return { ok: false, error: 'host 通道不可用' }
      }
      try {
        const value = await host.call('trkb/status', {})
        return { ok: true, data: value }
      } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : err) }
      }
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

    const styles = {
      wrap: { padding: '24px', maxWidth: 980, margin: '0 auto', fontFamily: 'inherit' },
      h1: { fontSize: 20, fontWeight: 600, margin: '0 0 4px' },
      sub: { fontSize: 13, opacity: 0.65, margin: '0 0 20px' },
      card: {
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))',
        borderRadius: 10, padding: '14px 16px', marginBottom: 12,
      },
      cardTitle: { fontSize: 15, fontWeight: 600, margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 8 },
      row: { display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '3px 0', gap: 16 },
      label: { opacity: 0.62, whiteSpace: 'nowrap' },
      badge: {
        fontSize: 11, padding: '1px 7px', borderRadius: 999,
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))', opacity: 0.8,
      },
      actions: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 },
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
      hint: { fontSize: 12, opacity: 0.55, marginTop: 6, lineHeight: 1.6 },
      empty: { textAlign: 'center', padding: '40px 16px', opacity: 0.65, fontSize: 13 },
      err: { fontSize: 12, color: 'var(--dsh-color-danger, #d9534f)', marginTop: 8 },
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

    /** 主面板。 */
    function Panel() {
      const host = React.useContext(HostContext)
      const [state, setState] = useState({ loading: true })

      const refresh = useCallback(async () => {
        setState((s) => ({ ...s, loading: true }))
        const res = await fetchStatus(host)
        setState(res.ok
          ? { loading: false, data: res.data }
          : { loading: false, error: res.error })
      }, [host])

      useEffect(() => { refresh() }, [refresh])

      /**
       * 把操作交给对话处理。
       * 用户要求：面板只发起，真正修改都落在与 AI 的对话里。
       */
      const ask = useCallback((text) => {
        try {
          window.dispatchEvent(new CustomEvent('dsh:composer-draft', { detail: { text } }))
        } catch {
          /* 事件不受支持时静默 */
        }
      }, [])

      const libraries = state.data && Array.isArray(state.data.libraries) ? state.data.libraries : []

      return h('div', { style: styles.wrap },
        h('div', { style: styles.h1 }, '树途知识库'),
        h('div', { style: styles.sub }, 'TreeRouteKB · 路由优先的本地知识导航'),

        state.loading ? h('div', { style: styles.empty }, '正在读取库状态…') : null,
        state.error ? h('div', { style: styles.err }, `读取失败：${state.error}`) : null,

        (!state.loading && !state.error && libraries.length === 0)
          ? h('div', { style: styles.empty },
            h('div', { style: { marginBottom: 8 } }, '还没有已建索引的知识库'),
            h('div', null, '在对话里说「帮我给 D:\\资料 建一个知识库」即可开始。'),
          )
          : null,

        (!state.loading && libraries.length > 0)
          ? libraries.map((lib) => h('div', { key: lib.library_id, style: styles.card },
            h('div', { style: styles.cardTitle },
              h('span', null, lib.library_path.split(/[\\/]/).filter(Boolean).pop() || lib.library_path),
              h('span', { style: styles.badge }, lib.library_class),
              lib.healthy ? null : h('span', {
                style: { ...styles.badge, color: 'var(--dsh-color-danger, #d9534f)' },
              }, '索引缺失'),
            ),
            h('div', { style: { ...styles.row, marginTop: 8 } },
              h('span', { style: styles.label }, '资料路径'), h('span', null, lib.library_path)),
            h('div', { style: styles.row },
              h('span', { style: styles.label }, '体量'), h('span', null, formatBytes(lib.bytes))),
            h('div', { style: styles.row },
              h('span', { style: styles.label }, '文件 / 片段'),
              h('span', null, `${lib.files} / ${lib.chunks}`)),
            h('div', { style: styles.row },
              h('span', { style: styles.label }, '虚拟分区'), h('span', null, String(lib.partitions))),
            h('div', { style: styles.row },
              h('span', { style: styles.label }, '建库时间'), h('span', null, formatTime(lib.built_at))),
            h('div', { style: styles.row },
              h('span', { style: styles.label }, '索引位置'),
              h('span', { style: { fontSize: 11, opacity: 0.7, wordBreak: 'break-all', textAlign: 'right' } }, lib.data_dir)),
          ))
          : null,

        h('div', { style: styles.actions },
          h('button', {
            style: styles.btnPrimary,
            onClick: () => ask('请用 trkb_query 在这个知识库里查一下：'),
          }, '查询资料'),
          h('button', {
            style: styles.btn,
            onClick: () => ask('帮我重新整理一下这个知识库的索引（用 trkb_init 全量重建）。'),
          }, '重新整理'),
          h('button', {
            style: styles.btn,
            onClick: () => ask('我想给一个新的资料目录建知识库，路径是：'),
          }, '添加知识库'),
          h('button', { style: styles.btn, onClick: refresh }, '刷新状态'),
        ),

        h('div', { style: styles.hint },
          '这里的按钮只是发起请求，真正执行都发生在对话里，方便你确认每一步做了什么。',
          state.data ? h('div', { style: { marginTop: 4 } }, `索引根目录：${state.data.trkb_root}`) : null,
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // host 通道：Client 到本包 Host 半的私有 RPC
        const host = ctx.get('host')
        const disposers = []

        disposers.push(ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          label: () => '树途知识库',
        }, PanelIcon))

        const Wrapped = function TrkbPanel() {
          return h(HostContext.Provider, { value: host }, h(Panel))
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
