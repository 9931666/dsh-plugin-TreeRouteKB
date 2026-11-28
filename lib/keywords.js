/**
 * 关键词提取与分区命名。
 *
 * 目标是产出"能支撑哪一类思考"的语义词，而不是高频噪声词。
 * v0 用纯本地启发式，不调外部模型：
 *   - 停用词（中文虚词 + 英文虚词 + 代码关键字）
 *   - bigram 只在中文串内部产生，天然避开了代码符号
 *   - 加权：标题/文件名命中 > 正文命中，词长 > 2 的更高权
 */
import { tokenize as tokenizeText } from './tokenize.js'

/** 英文虚词与代码关键字：这些词对"能力标签"没有意义。 */
const NOISE = new Set([
  // 英文虚词
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'you', 'are', 'not', 'but',
  'can', 'will', 'all', 'any', 'has', 'have', 'was', 'were', 'been', 'its', 'our',
  'your', 'their', 'which', 'what', 'when', 'who', 'how', 'why', 'where', 'than',
  'then', 'them', 'they', 'there', 'these', 'those', 'into', 'over', 'under',
  'such', 'some', 'more', 'most', 'very', 'just', 'also', 'only', 'use', 'used',
  'using', 'one', 'two', 'get', 'set', 'may', 'must', 'should', 'would', 'could',
  'does', 'did', 'done', 'make', 'made', 'new', 'old', 'see', 'way', 'well',
  // 代码关键字与噪声
  'const', 'let', 'var', 'function', 'return', 'import', 'export', 'default',
  'class', 'extends', 'async', 'await', 'true', 'false', 'null', 'undefined',
  'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try',
  'catch', 'throw', 'new', 'delete', 'typeof', 'instanceof', 'void', 'yield',
  'public', 'private', 'protected', 'static', 'final', 'abstract', 'interface',
  'string', 'number', 'boolean', 'object', 'array', 'void', 'any', 'this',
  'std', 'include', 'define', 'struct', 'typedef', 'namespace', 'template',
  'println', 'printf', 'console', 'log', 'error', 'warn', 'info', 'debug',
  'self', 'none', 'and', 'or', 'not', 'in', 'is', 'as', 'at', 'by', 'of', 'on',
  'to', 'be', 'do', 'go', 'no', 'so', 'up', 'we', 'it', 'my', 'me',
  // 文件与文档噪声
  'md', 'txt', 'json', 'yaml', 'yml', 'html', 'css', 'js', 'ts', 'py', 'cpp',
  'readme', 'license', 'changelog', 'contributing', 'authors', 'notice',
  'http', 'https', 'www', 'com', 'org', 'github', 'git', 'npm', 'pip', 'install',
  'test', 'tests', 'spec', 'src', 'lib', 'dist', 'build', 'node_modules',
  // 中文虚词
  '一个', '这个', '那个', '我们', '你们', '他们', '可以', '如果', '因为',
  '所以', '但是', '没有', '什么', '这样', '那样', '已经', '就是', '这些',
  '那些', '以及', '进行', '使用', '通过', '用于', '需要', '为了', '其中',
  '或者', '然后', '现在', '时候', '时候', '比如', '例如', '包括', '其中',
  '如何', '怎样', '什么', '是否', '不能', '不会', '没有', '不是', '还是',
  '这里', '那里', '之后', '之前', '同时', '并且', '而且', '或者', '另外',
  '为此', '因此', '从而', '根据', '按照', '关于', '对于', '由于',
])

/** 中文停用 bigram：切出来是虚词组合的二元组，也需要剔除。 */
const CN_STOP_BIGRAMS = new Set([
  '的是', '是的', '是这', '这也', '这就', '这种', '那个', '一个', '一些',
  '它们', '我们', '你们', '自己', '不是', '就是', '还有', '可以', '可能',
  '如果', '因为', '所以', '但是', '而且', '或者', '然后', '以及', '其中',
  '进行', '使用', '通过', '用于', '需要', '为了', '这样', '那样', '已经',
  '什么', '如何', '怎么', '这个', '那个', '这些', '那些', '时候', '现在',
  '之后', '之前', '同时', '并且', '另外', '因此', '从而', '根据', '按照',
  '关于', '对于', '由于', '还是', '或者', '这里', '那里', '于是',
])

/**
 * 判断一个 token 是否值得作为标签。
 * @param {string} token
 */
export function isMeaningful(token) {
  if (!token) return false
  if (token.length < 2) return false
  if (/^[\d\s._\-/#\\]+$/.test(token)) return false
  if (NOISE.has(token)) return false
  if (CN_STOP_BIGRAMS.has(token)) return false
  if (/^(.)\1+$/.test(token)) return false // "啊啊"、"哈哈"
  return true
}

/**
 * 从一批文档里提取有意义的标签。
 *
 * 加权规则：
 *   - 出现在文件名/标题里的词额外 ×3
 *   - token 长度 2 的正常权，中文 3 字以上的短语加权
 *   - 出现频率取对数，避免超高频词垄断
 *
 * @param {Array<{ relative: string, text: string }>} docs
 * @param {number} limit
 * @returns {string[]}
 */
export function extractKeywords(docs, limit = 10) {
  const freq = new Map()
  const titleBoost = new Map()

  for (const doc of docs) {
    // 标题词：文件名（去掉扩展名与分隔符）
    const titleTokens = tokenizeText(forTitle(doc.relative))
    for (const t of titleTokens) {
      if (!isMeaningful(t)) continue
      titleBoost.set(t, (titleBoost.get(t) ?? 0) + 1)
    }

    // 正文词：只取前若干字，控制开销
    const bodyTokens = tokenizeText(doc.text.slice(0, 4000))
    for (const t of bodyTokens) {
      if (!isMeaningful(t)) continue
      freq.set(t, (freq.get(t) ?? 0) + 1)
    }
  }

  const scored = []
  const seen = new Set([...freq.keys(), ...titleBoost.keys()])
  for (const token of seen) {
    const bodyFreq = freq.get(token) ?? 0
    const titleFreq = titleBoost.get(token) ?? 0
    // 文档频率的对数平滑 + 标题加权
    const score = Math.log1p(bodyFreq) + titleFreq * 3
    scored.push({ token, score, titleFreq, bodyFreq })
  }

  scored.sort((a, b) => b.score - a.score || b.titleFreq - a.titleFreq)

  // 去重相似词：若一个词是另一个词的子串且分差不大，保留长的
  const picked = []
  for (const item of scored) {
    if (picked.length >= limit) break
    const dup = picked.some((p) => p.token.includes(item.token) || item.token.includes(p.token))
    if (dup) continue
    picked.push(item)
  }
  return picked.map((p) => p.token)
}

function forTitle(relPath) {
  const base = relPath.split('/').pop() ?? relPath
  return base.replace(/\.[^.]+$/, '').replace(/[._\-]+/g, ' ')
}
