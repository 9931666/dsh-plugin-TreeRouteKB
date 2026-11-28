/**
 * TreeRouteKB 的 Client 半：左侧栏入口 + 主面板。
 *
 * 设计约定（来自用户要求）：
 *   - 左侧栏放一个入口，用户主要在这里查看知识库、发起操作
 *   - 「更换知识库 / 添加知识库 / 重新整理」这类操作，
 *     面板只负责发起，真正执行落到与 AI 的对话里
 *
 * 数据来源说明：
 *   Client 半读取 Host 数据需要自定义 Remote 端点（依赖编译期装饰器，
 *   手写不现实）。因此面板不查询实时数据，而是把「怎么查、怎么操作」
 *   直接告诉用户——所有这些都通过对话里的工具完成，这也保证了
 *   用户能看见每一步发生了什么。
 */
window.__ModuleLoader__.load({
  id: '@local/tree-route-kb',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState } = React

    const PANEL_ID = 'trkb'

    const styles = {
      wrap: { padding: '28px 24px', maxWidth: 820, margin: '0 auto', fontFamily: 'inherit', fontSize: 14 },
      h1: { fontSize: 21, fontWeight: 600, margin: '0 0 6px' },
      sub: { fontSize: 13, opacity: 0.65, margin: '0 0 24px' },
      card: {
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))',
        borderRadius: 10, padding: '16px 18px', marginBottom: 14,
      },
      cardTitle: { fontSize: 14, fontWeight: 600, margin: '0 0 10px' },
      actions: { display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 18 },
      btn: {
        fontSize: 13, padding: '8px 15px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.28))',
        background: 'transparent', color: 'inherit', fontFamily: 'inherit',
      },
      btnPrimary: {
        fontSize: 13, padding: '8px 15px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsh-color-accent, #4a7dff)',
        background: 'var(--dsh-color-accent, #4a7dff)', color: '#fff', fontFamily: 'inherit',
      },
      code: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 12.5,
        background: 'var(--dsh-color-surface-subtle, rgba(127,127,127,.1))',
        padding: '2px 6px', borderRadius: 5,
      },
      block: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 12, lineHeight: 1.7,
        background: 'var(--dsh-color-surface-subtle, rgba(127,127,127,.08))',
        border: '1px solid var(--dsh-color-border-subtle, rgba(127,127,127,.2))',
        borderRadius: 8, padding: '10px 12px', margin: '8px 0',
        whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      },
      row: { display: 'flex', gap: 10, fontSize: 13, padding: '5px 0', alignItems: 'baseline' },
      num: { opacity: 0.45, minWidth: 18 },
      hint: { fontSize: 12, opacity: 0.55, lineHeight: 1.7, marginTop: 8 },
      copied: { fontSize: 11, color: 'var(--dsh-color-success, #2ea043)', marginLeft: 6 },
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

    /** 把一句请求放进输入框草稿。 */
    function useAsk() {
      const [copied, setCopied] = useState(false)
      return {
        copied,
        ask(text) {
          try {
            window.dispatchEvent(new CustomEvent('dsh:composer-draft', { detail: { text } }))
          } catch {
            /* 事件不支持时退化为复制 */
          }
          try {
            navigator.clipboard.writeText(text)
            setCopied(true)
            setTimeout(() => setCopied(false), 1600)
          } catch {
            /* 剪贴板不可用也无妨 */
          }
        },
        copy(text) {
          try {
            navigator.clipboard.writeText(text)
            setCopied(true)
            setTimeout(() => setCopied(false), 1600)
          } catch {
            /* 忽略 */
          }
        },
      }
    }

    function Panel() {
      const { ask, copy, copied } = useAsk()

      return h('div', { style: styles.wrap },
        h('div', { style: styles.h1 }, '树途知识库'),
        h('div', { style: styles.sub }, 'TreeRouteKB · 路由优先的本地知识导航'),

        h('div', { style: styles.actions },
          h('button', {
            style: styles.btnPrimary,
            onClick: () => ask('用 trkb_status 看看我现在的知识库状态'),
          }, '查看库状态'),
          h('button', {
            style: styles.btn,
            onClick: () => ask('用 trkb_query 在这个知识库里查一下：'),
          }, '查询资料'),
          h('button', {
            style: styles.btn,
            onClick: () => ask('帮我建一个知识库，资料目录是：'),
          }, '新建知识库'),
          h('button', {
            style: styles.btn,
            onClick: () => ask('用 trkb_init 重新整理这个知识库的索引'),
          }, '重新整理'),
          copied ? h('span', { style: styles.copied }, '已复制到剪贴板') : null,
        ),

        h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, '为什么按钮不直接操作？'),
          h('div', { style: { fontSize: 13, lineHeight: 1.8, opacity: 0.8 } },
            '这里的按钮把请求写进对话，由 AI 用工具执行。这样你能看到每一步做了什么：',
            '扫描了多少文件、跳过了哪些、生成了几个分区、查询走了哪条路径。',
          ),
          h('div', { style: styles.hint },
            '按钮同时会把内容复制到剪贴板，如果输入框没收到，直接粘贴即可。'),
        ),

        h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, '三个工具'),
          h('div', { style: styles.row },
            h('span', { style: styles.num }, '1'),
            h('span', null,
              h('span', { style: styles.code }, 'trkb_init'),
              ' 建库 / 重建，参数 library_path、depth、allow_ai_slice'),
          ),
          h('div', { style: styles.row },
            h('span', { style: styles.num }, '2'),
            h('span', null,
              h('span', { style: styles.code }, 'trkb_query'),
              ' 查询，参数 question、library_id、mode、limit'),
          ),
          h('div', { style: styles.row },
            h('span', { style: styles.num }, '3'),
            h('span', null,
              h('span', { style: styles.code }, 'trkb_status'),
              ' 查看所有库的状态'),
          ),
        ),

        h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, '录入深度 depth'),
          h('div', { style: { fontSize: 13, lineHeight: 1.9, opacity: 0.8 } },
            h('div', null, h('b', null, 'quick'), ' 只按目录分组，不读正文，最快'),
            h('div', null, h('b', null, 'standard'), '（默认）读正文提取语义标签'),
            h('div', null, h('b', null, 'deep'), ' 更细的分区与标签，最慢'),
          ),
        ),

        h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, 'AI 切片开关 allow_ai_slice'),
          h('div', { style: { fontSize: 13, lineHeight: 1.9, opacity: 0.8 } },
            h('div', null, h('b', null, 'true'), '（默认）长文档切成多段索引，命中更精准，但同一份文件可能出现多次'),
            h('div', null, h('b', null, 'false'), ' 整份文件作为一个整体索引，一份文件只出现一次'),
          ),
          h('div', { style: styles.block },
            'trkb_init({',
            '\n  library_path: "D:/我的笔记",',
            '\n  depth: "standard",',
            '\n  allow_ai_slice: true',
            '\n})',
          ),
        ),

        h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, '三档演示库'),
          h('div', { style: { fontSize: 13, lineHeight: 1.9, opacity: 0.8 } },
            '工作区里有 samples/ 目录，small、middle、large 三档各放了几份小资料，',
            '用来快速看效果。让 AI 执行：',
          ),
          h('div', { style: styles.block },
            'node samples/build-demos.mjs   →  建三档演示库',
            '\nnode samples/demo-query.mjs    →  跑演示查询',
          ),
        ),

        h('div', { style: styles.card },
          h('div', { style: styles.cardTitle }, '索引放在哪里'),
          h('div', { style: { fontSize: 13, lineHeight: 1.9, opacity: 0.8 } },
            '所有索引在 ',
            h('span', { style: styles.code }, '~/.trkb/'),
            ' 下，原始资料目录一个字节都不会被写入。',
            '删除插件不会删除索引，需要清理直接删这个目录。',
          ),
        ),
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
          label: () => '树途知识库',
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
