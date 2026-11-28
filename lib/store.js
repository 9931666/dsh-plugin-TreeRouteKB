/**
 * SQLite FTS5 存储层：叶子召回 + 文件元数据 + 节点 manifest。
 *
 * 全部用 node:sqlite（Node 22+ 内置），零第三方依赖。
 * 索引落在 ~/.trkb/libraries/<library_id>/index.db，原始资料目录零写入。
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { toIndexText, toMatchQuery } from './tokenize.js'

const SCHEMA_VERSION = 1

/**
 * 打开（或创建）一个库的索引数据库。
 * @param {string} dbPath 绝对路径
 */
export function openStore(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  migrate(db)
  return new Store(db)
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      rel_path TEXT NOT NULL,
      abs_path TEXT NOT NULL,
      kind TEXT NOT NULL,
      tier INTEGER NOT NULL,
      size INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      content_hash TEXT NOT NULL,
      skill TEXT,
      node_id TEXT,
      token_est INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS files_node ON files(node_id);
    CREATE INDEX IF NOT EXISTS files_rel ON files(rel_path);

    CREATE TABLE IF NOT EXISTS chunks (
      id TEXT PRIMARY KEY,
      rowid INTEGER NOT NULL,
      file_id TEXT NOT NULL,
      node_id TEXT,
      ordinal INTEGER NOT NULL,
      text TEXT NOT NULL,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS chunks_rowid ON chunks(rowid);
    CREATE INDEX IF NOT EXISTS chunks_file ON chunks(file_id);
    CREATE INDEX IF NOT EXISTS chunks_node ON chunks(node_id);

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      node_type TEXT NOT NULL,
      title TEXT NOT NULL,
      capability TEXT NOT NULL DEFAULT '[]',
      exclude TEXT NOT NULL DEFAULT '[]',
      trigger_hint TEXT NOT NULL DEFAULT '[]',
      priority INTEGER NOT NULL DEFAULT 50,
      self_token_est INTEGER NOT NULL DEFAULT 0,
      byte_size_hint INTEGER NOT NULL DEFAULT 0,
      file_count INTEGER NOT NULL DEFAULT 0,
      depth INTEGER NOT NULL DEFAULT 0,
      fallback TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS nodes_parent ON nodes(parent_id);
    CREATE INDEX IF NOT EXISTS nodes_depth ON nodes(depth);
  `)

  // 全文索引：正文存入 bigram 切分后的 token 串
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
      title, body, tokenize = 'unicode61'
    );
  `)
}

class Store {
  /** @param {import('node:sqlite').DatabaseSync} db */
  constructor(db) {
    this.db = db
    this.#stmts = new Map()
  }

  #stmts

  #stmt(sql) {
    let s = this.#stmts.get(sql)
    if (!s) {
      s = this.db.prepare(sql)
      this.#stmts.set(sql, s)
    }
    return s
  }

  /** 清空全库内容（全量重建用）。 */
  clear() {
    this.db.exec(`
      DELETE FROM chunks_fts;
      DELETE FROM chunks;
      DELETE FROM files;
      DELETE FROM nodes;
    `)
    this.db.exec('DELETE FROM meta')
  }

  getMeta(key) {
    const row = this.#stmt('SELECT value FROM meta WHERE key = ?').get(key)
    return row ? row.value : undefined
  }

  setMeta(key, value) {
    this.#stmt('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value))
  }

  /** 批量写入，调用方负责包在 transaction 里。 */
  transaction(fn) {
    this.db.exec('BEGIN')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  insertFile(file) {
    this.#stmt(`
      INSERT INTO files (id, rel_path, abs_path, kind, tier, size, mtime_ms, content_hash, skill, node_id, token_est)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      file.id, file.relPath, file.absPath, file.kind, file.tier,
      file.size, file.mtimeMs, file.contentHash, file.skill ?? null,
      file.nodeId ?? null, file.tokenEst ?? 0,
    )
  }

  insertChunk(chunk) {
    const rid = rowidOf(chunk.id)
    this.#stmt(`
      INSERT INTO chunks (id, rowid, file_id, node_id, ordinal, text)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(chunk.id, rid, chunk.fileId, chunk.nodeId ?? null, chunk.ordinal, chunk.text)

    this.#stmt(`
      INSERT INTO chunks_fts (rowid, title, body) VALUES (?, ?, ?)
    `).run(
      rid,
      toIndexText(chunk.title ?? ''),
      toIndexText(chunk.text),
    )
  }

  insertNode(node) {
    this.#stmt(`
      INSERT INTO nodes (
        id, parent_id, node_type, title, capability, exclude, trigger_hint,
        priority, self_token_est, byte_size_hint, file_count, depth, fallback
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      node.id, node.parentId ?? null, node.nodeType, node.title,
      JSON.stringify(node.capability ?? []),
      JSON.stringify(node.exclude ?? []),
      JSON.stringify(node.triggerHint ?? []),
      node.priority ?? 50,
      node.selfTokenEst ?? 0,
      node.byteSizeHint ?? 0,
      node.fileCount ?? 0,
      node.depth ?? 0,
      JSON.stringify(node.fallback ?? {}),
    )
  }

  getNode(id) {
    const row = this.#stmt('SELECT * FROM nodes WHERE id = ?').get(id)
    return row ? mapNode(row) : undefined
  }

  rootNode() {
    const row = this.#stmt("SELECT * FROM nodes WHERE node_type = 'root' LIMIT 1").get()
    return row ? mapNode(row) : undefined
  }

  childrenOf(parentId) {
    return this.#stmt('SELECT * FROM nodes WHERE parent_id = ? ORDER BY priority DESC, file_count DESC')
      .all(parentId)
      .map(mapNode)
  }

  /** 任意非根节点，用于面包屑。 */
  nodesByDepth(depth) {
    return this.#stmt('SELECT * FROM nodes WHERE depth = ? ORDER BY priority DESC')
      .all(depth)
      .map(mapNode)
  }

  fileById(id) {
    return this.#stmt('SELECT * FROM files WHERE id = ?').get(id)
  }

  filesOfNode(nodeId) {
    return this.#stmt('SELECT * FROM files WHERE node_id = ?').all(nodeId)
  }

  /**
   * 在限定节点集合内做 FTS5 检索。
   * @param {string} query 原始查询词
   * @param {{ nodeIds?: string[], limit?: number }} [options]
   */
  search(query, options = {}) {
    const match = toMatchQuery(query)
    if (!match) return { rows: [], match }
    const limit = options.limit ?? 10
    const nodeIds = options.nodeIds

    if (nodeIds && nodeIds.length === 0) return { rows: [], match }

    const filter = nodeIds
      ? `AND c.node_id IN (${nodeIds.map(() => '?').join(', ')})`
      : ''
    const params = nodeIds ? [match, ...nodeIds, limit] : [match, limit]

    const rows = this.#stmt(`
      SELECT c.id AS chunk_id, c.file_id, c.node_id, c.ordinal, c.text,
             f.rel_path, f.abs_path, f.kind, f.skill,
             bm25(chunks_fts) AS score
      FROM chunks_fts
      JOIN chunks c ON c.rowid = chunks_fts.rowid
      JOIN files f ON f.id = c.file_id
      WHERE chunks_fts MATCH ? ${filter}
      ORDER BY score
      LIMIT ?
    `).all(...params)
    return { rows, match }
  }

  /** 全局统计。 */
  stats() {
    const files = this.#stmt('SELECT count(*) AS n, coalesce(sum(size),0) AS bytes FROM files').get()
    const chunks = this.#stmt('SELECT count(*) AS n FROM chunks').get()
    const nodes = this.#stmt('SELECT node_type, count(*) AS n FROM nodes GROUP BY node_type').all()
    return {
      files: files.n,
      bytes: files.bytes,
      chunks: chunks.n,
      nodes,
    }
  }

  close() {
    this.#stmts.clear()
    this.db.close()
  }
}

/** chunks.id 是文本 uuid，FTS5 需要整数 rowid：取其哈希低 53 位。 */
function rowidOf(id) {
  let h = 0n
  for (let i = 0; i < id.length; i += 1) {
    h = (h * 131n + BigInt(id.charCodeAt(i))) & 0xfffffffffffffn
  }
  return h === 0n ? 1 : h
}

function mapNode(row) {
  return {
    id: row.id,
    parentId: row.parent_id,
    nodeType: row.node_type,
    title: row.title,
    capability: JSON.parse(row.capability),
    exclude: JSON.parse(row.exclude),
    triggerHint: JSON.parse(row.trigger_hint),
    priority: row.priority,
    selfTokenEst: row.self_token_est,
    byteSizeHint: row.byte_size_hint,
    fileCount: row.file_count,
    depth: row.depth,
    fallback: JSON.parse(row.fallback),
  }
}

export { SCHEMA_VERSION }
