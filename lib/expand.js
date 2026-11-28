/**
 * 查询扩展：把用户的自然语言问题扩展成更全面的检索词。
 *
 * 实测问题：用户问「数组和链表哪个快」时，文档里写的是「数组在内存中连续存储，
 * 随机访问是 O(1)」，两边没有共同的 bigram，于是完全召回失败。
 *
 * 这里用纯本地的同义词表 + 问题模式识别做扩展，不依赖任何模型：
 *   1. 同义词归并：把「哪个快 / 性能 / 效率」这类词映射到共同概念
 *   2. 疑问词剥离：把「怎么 / 如何 / 为什么 / 什么」从检索词里去掉
 *   3. 复合问题拆解：「A 和 B 哪个好」拆成 A、B 两次检索
 *
 * 目标是提升召回，而不是精确匹配——多召回再由 BM25 排序。
 */

/** 中文疑问与虚词：这些词出现在问句里但对检索没有帮助。 */
const QUESTION_WORDS = [
  '怎么', '如何', '为什么', '为何', '什么是', '什么', '哪些', '哪个', '哪个好',
  '怎样', '多少', '是否', '能不能', '可不可以', '要不要', '需不需要',
  '请问', '帮我', '告诉我', '解释', '说明一下', '介绍一下',
  '一下', '吗', '呢', '吧', '的', '了', '是', '在', '有', '和', '与', '及',
]

/**
 * 同义词组：同一组里的词会互相扩展。
 * 只收「用户问法」与「文档写法」差异明显的常见对。
 */
const SYNONYM_GROUPS = [
  // 性能与效率
  ['快', '慢', '性能', '效率', '耗时', '速度', '复杂度', 'O(1)', 'O(n)', '开销'],
  // 选择与对比
  ['哪个好', '如何选择', '选哪个', '对比', '区别', '差异', '优缺点', '适用', '场景'],
  // 原因
  ['为什么', '原因', '原理', '本质', '机制', '怎么实现', '如何实现'],
  // 平衡与稳定
  ['平衡', '自平衡', '旋转', '变色', '退化', '稳定'],
  // 索引与检索
  ['索引', '检索', '查找', '搜索', '全文', '匹配'],
  // 数据库
  ['数据库', 'DB', 'MySQL', '存储', '表', '事务', '隔离'],
  // 前端状态
  ['状态管理', 'state', '数据流', '共享', '全局'],
  // 防抖节流
  ['防抖', '节流', 'debounce', 'throttle', '频繁触发', '请求过多'],
  // 写作
  ['人物', '角色', '主角', '人物弧光', '成长', '转变'],
  ['结构', '三幕', '幕', '情节', '节奏'],
  // 工程
  ['提交', 'commit', '版本', 'git', '分支'],
  ['测试', '单测', '单元测试', 'test'],
  ['评审', 'review', '代码评审', '检查'],
  // 运维
  ['监控', '告警', '指标', '日志', '可观测'],
]

/** 预建 词 → 同组其他词 的映射。 */
const SYNONYM_MAP = new Map()
for (const group of SYNONYM_GROUPS) {
  for (const word of group) {
    const others = group.filter((w) => w !== word)
    if (!SYNONYM_MAP.has(word)) SYNONYM_MAP.set(word, new Set())
    for (const o of others) SYNONYM_MAP.get(word).add(o)
  }
}

/**
 * 从问题里剥离疑问词与虚词。
 * @param {string} question
 * @returns {string}
 */
export function stripQuestionWords(question) {
  let out = String(question ?? '')
  // 长的先替换，避免「为什么」被「什么」先拆坏
  const sorted = [...QUESTION_WORDS].sort((a, b) => b.length - a.length)
  for (const w of sorted) {
    out = out.split(w).join(' ')
  }
  return out.replace(/\s+/g, ' ').trim()
}

/**
 * 为问题生成扩展检索词组。
 *
 * 返回的每一项都会被独立检索，结果合并去重。
 * 第一项通常是原问题（权重最高）。
 *
 * @param {string} question
 * @returns {Array<{ term: string, weight: number }>}
 */
export function expandQuery(question) {
  const original = String(question ?? '').trim()
  if (!original) return []

  const terms = new Map()
  const add = (term, weight) => {
    const t = String(term ?? '').trim()
    if (!t || t.length < 1) return
    const prev = terms.get(t)
    if (prev == null || weight > prev) terms.set(t, weight)
  }

  // 1. 原问题，权重最高
  add(original, 3)

  // 2. 剥离疑问词后的核心词
  const core = stripQuestionWords(original)
  if (core && core !== original) add(core, 2)

  // 3. 拆分「A 和 B 哪个好」这类复合问题
  const parts = original.split(/和|与|跟|对比|还是|vs\.?|VS|、|，|,/i)
    .map((s) => stripQuestionWords(s))
    .filter((s) => s.length >= 1)
  if (parts.length > 1) {
    for (const p of parts) add(p, 2)
  }

  // 4. 同义词扩展：把命中的关键词替换成同组其他词
  const sources = [original, core, ...parts]
  for (const src of sources) {
    if (!src) continue
    for (const [word, others] of SYNONYM_MAP) {
      if (!src.includes(word)) continue
      // 用同组词替换后作为新的检索式
      for (const other of others) {
        add(src.split(word).join(other), 2)
        // 单独检索同义词本身也有价值（文档里可能只出现这个词）
        add(other, 1)
      }
    }
  }

  return [...terms.entries()]
    .map(([term, weight]) => ({ term, weight }))
    .sort((a, b) => b.weight - a.weight)
}

export { SYNONYM_GROUPS, QUESTION_WORDS }
