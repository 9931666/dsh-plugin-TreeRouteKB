/**
 * 目录扫描 + 文件指纹 + 格式归一化。
 *
 * 原始资料目录全程只读：本模块只调用 stat / readFile，绝不写入。
 *
 * 分级接纳（v0-SCOPE 3.1）：
 *   tier 1  可索引   —— md / txt / rst / docx / 代码 / skill 包
 *   tier 2  降级接纳 —— .pdf / .doc（需要外部工具，v0 只留接口）
 *   tier 3  拒收     —— 图片、压缩包、音视频、二进制、超大文件
 */
import { createHash } from 'node:crypto'
import { opendir, readFile, stat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** 单文件上限：超过则跳过并记日志（v0-SCOPE 3.3 / DEFERRED 6-8）。 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024

/** 目录扫描时跳过的目录名。 */
const SKIP_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', '__pycache__', '.venv', 'venv',
  '.idea', '.vscode', 'dist', 'build', 'target', '.next', '.cache',
  '.trkb', // 自己将来的索引目录（虽然索引外置，防御性跳过）
])

/** 一级格式表：扩展名 → 处理器类型。 */
const TIER1 = new Map(Object.entries({
  '.md': 'markdown', '.markdown': 'markdown', '.mdx': 'markdown',
  '.txt': 'text', '.text': 'text', '.log': 'text',
  '.rst': 'text',
  '.docx': 'docx',
  // 源码与结构化文本：一律按纯文本读，不做语法分析
  '.py': 'code', '.cpp': 'code', '.cc': 'code', '.cxx': 'code', '.h': 'code', '.hpp': 'code',
  '.c': 'code', '.js': 'code', '.mjs': 'code', '.cjs': 'code', '.jsx': 'code',
  '.ts': 'code', '.tsx': 'code', '.java': 'code', '.rs': 'code', '.go': 'code',
  '.cs': 'code', '.rb': 'code', '.php': 'code', '.sh': 'code', '.bash': 'code',
  '.ps1': 'code', '.bat': 'code', '.lua': 'code', '.kt': 'code', '.swift': 'code',
  '.scala': 'code', '.sql': 'code', '.json': 'code', '.jsonc': 'code',
  '.yaml': 'code', '.yml': 'code', '.toml': 'code', '.ini': 'code', '.cfg': 'code',
  '.xml': 'code', '.html': 'code', '.htm': 'code', '.css': 'code', '.scss': 'code',
  '.less': 'code', '.vue': 'code', '.svelte': 'code', '.proto': 'code',
  '.gradle': 'code', '.cmake': 'code', '.mk': 'code', '.dockerfile': 'code',
}))

/** 二级格式表：需要外部工具，v0 只识别不解析。 */
const TIER2 = new Map(Object.entries({
  '.pdf': 'pdf',
  '.doc': 'doc',
}))

/** 三级：明确拒收的扩展名（用于给出准确的原因）。 */
const TIER3 = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg', '.tiff', '.psd',
  '.zip', '.7z', '.rar', '.tar', '.gz', '.bz2', '.xz', '.zst',
  '.mp3', '.wav', '.flac', '.m4a', '.ogg',
  '.mp4', '.mkv', '.avi', '.mov', '.webm',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.a', '.lib', '.class', '.pyc',
  '.db', '.sqlite', '.sqlite3', '.mdb',
  '.xlsx', '.xls', '.pptx', '.ppt', '.ipynb', '.tex', '.bib',
  '.ttf', '.otf', '.woff', '.woff2',
])

/** 无扩展名但按文本处理的白名单文件名（一律小写比较）。 */
const TEXT_FILENAMES = new Set([
  'dockerfile', 'makefile', 'cmakelists.txt', 'license', 'readme',
  'notice', 'changelog', 'authors', 'contributing', 'skill.md',
  'gitignore', 'gitattributes', 'gitmodules', 'editorconfig',
  'dockerignore', 'npmignore', 'env', 'lock',
])

/**
 * 判断一个文件是否接纳，以及如何解析。
 * @param {string} filePath
 * @param {number} size
 * @returns {{ accept: boolean, tier: 1|2|3, kind: string, reason?: string }}
 */
export function classify(filePath, size) {
  const base = filePath.slice(filePath.lastIndexOf(sep) + 1)
  const lower = base.toLowerCase()
  const ext = extname(lower)

  if (size > MAX_FILE_BYTES) {
    return { accept: false, tier: 3, kind: 'too-large', reason: `超过 ${MAX_FILE_BYTES} 字节上限` }
  }
  if (TIER3.has(ext)) {
    return { accept: false, tier: 3, kind: 'rejected', reason: `不支持的格式 ${ext}` }
  }
  const t1 = TIER1.get(ext)
  if (t1) return { accept: true, tier: 1, kind: t1 }

  const t2 = TIER2.get(ext)
  if (t2) return { accept: true, tier: 2, kind: t2, reason: '需要外部解析工具，v0 暂不解析' }

  if (!ext && TEXT_FILENAMES.has(lower)) {
    return { accept: true, tier: 1, kind: 'text' }
  }
  // 点开头的配置文件（.gitignore / .env / .eslintrc 等）当作文本
  if (!ext && lower.startsWith('.')) {
    return { accept: true, tier: 1, kind: 'text' }
  }
  return { accept: false, tier: 3, kind: 'unknown', reason: `未识别的格式 ${ext || base}` }
}

/**
 * 递归扫描一个目录。
 * 返回被接纳的文件列表与被拒收的统计；不抛异常，读不了的目录记入 errors。
 * @param {string} root 绝对路径
 * @param {{ onProgress?: (info: { scanned: number, accepted: number }) => void }} [options]
 */
export async function scanTree(root, options = {}) {
  const accepted = []
  const rejected = []
  const errors = []
  const skillDirs = new Map() // 绝对目录 → { name }
  let scanned = 0

  async function walk(dir) {
    let handle
    try {
      handle = await opendir(dir)
    } catch (err) {
      errors.push({ path: dir, error: err.message })
      return
    }
    const entries = []
    for await (const entry of handle) entries.push(entry)

    // 先判断这一层是不是 skill 包：存在 SKILL.md 则整包作为一个单元
    const isSkill = entries.some((e) => e.isFile() && e.name.toLowerCase() === 'skill.md')
    if (isSkill && dir !== root) {
      skillDirs.set(dir, { name: relative(root, dir).split(sep).join('/') })
      // skill 包内部仍然逐文件索引，这样命中后能给出包内路径
    }

    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(full)
        continue
      }
      if (!entry.isFile()) continue
      scanned += 1
      let info
      try {
        info = await stat(full)
      } catch (err) {
        errors.push({ path: full, error: err.message })
        continue
      }
      const verdict = classify(full, info.size)
      if (!verdict.accept) {
        rejected.push({ path: relative(root, full).split(sep).join('/'), kind: verdict.kind, reason: verdict.reason })
        continue
      }
      accepted.push({
        absolute: full,
        relative: relative(root, full).split(sep).join('/'),
        size: info.size,
        mtimeMs: info.mtimeMs,
        kind: verdict.kind,
        tier: verdict.tier,
      })
      if (options.onProgress && scanned % 500 === 0) {
        options.onProgress({ scanned, accepted: accepted.length })
      }
    }
  }

  await walk(root)

  // 给 skill 包内的文件打上 skill 标记
  for (const [dirPath, meta] of skillDirs) {
    const prefix = relative(root, dirPath).split(sep).join('/')
    for (const f of accepted) {
      if (f.relative === prefix || f.relative.startsWith(`${prefix}/`)) {
        f.skill = meta.name
      }
    }
  }

  return { accepted, rejected, errors, stats: { scanned, skillDirs: skillDirs.size } }
}

/**
 * 读取一个文件并归一化为纯文本。
 * 返回 { text, degraded } ；无法读取时返回 { text: null, reason }。
 * @param {{ absolute: string, kind: string, tier: number }} file
 */
export async function readAsText(file) {
  if (file.tier === 2) {
    return { text: null, reason: '需要外部解析工具（v0 暂不支持）', degraded: true }
  }
  let raw
  try {
    raw = await readFile(file.absolute)
  } catch (err) {
    return { text: null, reason: err.message, degraded: true }
  }
  try {
    switch (file.kind) {
      case 'docx':
        return { text: extractDocxText(raw), degraded: false }
      case 'markdown':
      case 'code':
      case 'text':
      default: {
        const text = decodeText(raw)
        return text == null
          ? { text: null, reason: '无法按文本解码', degraded: true }
          : { text, degraded: false }
      }
    }
  } catch (err) {
    return { text: null, reason: err.message, degraded: true }
  }
}

/**
 * 解码文本：优先 UTF-8，其次 GB18030（中文 Windows 常见）。
 * 用严格解码失败来判断，避免出现大量替换字符。
 */
function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    buf = buf.subarray(3)
  }
  // 含大量 NUL 视为二进制
  const probe = buf.subarray(0, Math.min(buf.length, 4096))
  let nul = 0
  for (const byte of probe) if (byte === 0) nul += 1
  if (probe.length > 0 && nul / probe.length > 0.1) return null

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf)
    } catch {
      return new TextDecoder('utf-8').decode(buf)
    }
  }
}

/**
 * 从 .docx（本质是 zip）里提取正文纯文本。
 * 只用 Node 标准库：zlib 解压 + 正则剥离标签，不引第三方依赖。
 * 样式、表格结构会丢失，但正文段落完整。
 */
export function extractDocxText(buf) {
  const xml = readZipEntry(buf, 'word/document.xml')
  if (!xml) throw new Error('docx 中未找到 word/document.xml')
  // 段落与换行
  const withBreaks = xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
  // 只保留 w:t 内的文字，其余标签剥离
  const pieces = []
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|(\n)/g
  let m
  while ((m = re.exec(withBreaks))) {
    if (m[1] != null) pieces.push(decodeXmlEntities(m[1]))
    else if (m[2]) pieces.push('\n')
  }
  return pieces.join('').replace(/\n{3,}/g, '\n\n').trim()
}

function decodeXmlEntities(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 从 zip 缓冲区读取指定条目的文本内容（仅支持 store / deflate）。 */
function readZipEntry(buf, wantedName) {
  // 定位中央目录：End of Central Directory 签名 0x06054b50，从尾部向前找
  const EOCD_SIG = 0x06054b50
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66560); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 zip/docx：未找到中央目录')
  const count = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)

  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break
    const method = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen)
    if (name === wantedName) {
      // 读本地文件头拿到真实的额外字段长度
      const localNameLen = buf.readUInt16LE(localOffset + 26)
      const localExtraLen = buf.readUInt16LE(localOffset + 28)
      const dataStart = localOffset + 30 + localNameLen + localExtraLen
      const data = buf.subarray(dataStart, dataStart + compressedSize)
      if (method === 0) return data.toString('utf8')
      if (method === 8) return inflateRawSync(data).toString('utf8')
      throw new Error(`不支持的 zip 压缩方式 ${method}`)
    }
    offset += 46 + nameLen + extraLen + commentLen
  }
  return null
}

/** 文件内容哈希，用于变化侦测（v0 只做统计，不做增量）。 */
export function hashContent(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}
