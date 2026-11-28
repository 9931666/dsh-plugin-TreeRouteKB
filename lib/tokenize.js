/**
 * 中文感知的文本切分与 bigram 分词。
 *
 * FTS5 自带的 unicode61 分词器对中文完全无效（实测「红黑树」命中 0），
 * 因此在入库与查询两侧都由应用层做 bigram 切分，再用空格连接交给 FTS5。
 *
 *   "红黑树是一种自平衡树"  →  "红黑 黑树 树是 是一 一种 种自 自平 平衡 衡树"
 *   "React 组件"            →  "React 组件"
 *
 * 这样 FTS5 只需把输入当成普通空白分隔的 token 流，中文查询即可命中。
 */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+|[^\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+/g

/** 是否为中日韩字符。 */
export function isCjk(ch) {
  return CJK.test(ch)
}

/**
 * 把一段混合文本切成 bigram token 列表。
 * 连续 CJK 串切成两两相邻的二元组；非 CJK 串按空白切成整词。
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  if (!text) return []
  const out = []
  const segments = String(text).match(CJK_RUN)
  if (!segments) return []
  for (const seg of segments) {
    if (CJK.test(seg)) {
      if (seg.length === 1) {
        out.push(seg)
      } else {
        for (let i = 0; i < seg.length - 1; i += 1) out.push(seg.slice(i, i + 2))
      }
    } else {
      for (const word of seg.split(/[^\p{L}\p{N}_]+/u)) {
        if (word) out.push(word.toLowerCase())
      }
    }
  }
  return out
}

/** 把文本转成可直接存入 FTS5 的 token 串。 */
export function toIndexText(text) {
  return tokenize(text).join(' ')
}

/**
 * 把查询词转成 FTS5 MATCH 表达式：各 bigram 用 OR 连接，提升召回。
 * 单个短查询（1 个 token）时直接返回该 token。
 * @param {string} query
 * @returns {string} FTS5 MATCH 表达式；无有效 token 时返回空串
 */
export function toMatchQuery(query) {
  const tokens = tokenize(query)
  if (tokens.length === 0) return ''
  const uniq = [...new Set(tokens)]
  if (uniq.length === 1) return `"${escapeToken(uniq[0])}"`
  return uniq.map((t) => `"${escapeToken(t)}"`).join(' OR ')
}

function escapeToken(token) {
  return token.replace(/"/g, '""')
}

/**
 * 按段落/长度切块。用于把长文档切成适合检索与阅读的片段。
 * @param {string} text
 * @param {{ maxChars?: number, overlapChars?: number }} [options]
 * @returns {string[]}
 */
export function chunk(text, options = {}) {
  const maxChars = options.maxChars ?? 1200
  const overlap = options.overlapChars ?? 120
  const clean = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!clean) return []
  if (clean.length <= maxChars) return [clean]

  const chunks = []
  let start = 0
  while (start < clean.length) {
    let end = Math.min(start + maxChars, clean.length)
    if (end < clean.length) {
      // 尽量在段落或句子边界断开，避免把一句话切成两半
      const window = clean.slice(start, end)
      const boundary = Math.max(
        window.lastIndexOf('\n\n'),
        window.lastIndexOf('\n'),
        window.lastIndexOf('。'),
        window.lastIndexOf('. '),
      )
      if (boundary > maxChars * 0.5) end = start + boundary + 1
    }
    const piece = clean.slice(start, end).trim()
    if (piece) chunks.push(piece)
    if (end >= clean.length) break
    start = Math.max(end - overlap, start + 1)
  }
  return chunks
}

/** 粗略估算 token 数：CJK 约 0.6 token/字，其余约 0.25 token/字符。 */
export function estimateTokens(text) {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (const ch of String(text)) {
    if (CJK.test(ch)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk * 0.6 + other * 0.25)
}
