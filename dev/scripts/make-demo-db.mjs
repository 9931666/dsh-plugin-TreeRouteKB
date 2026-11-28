// 分两步建演示数据库库，避免同进程内读写交替导致的只读冲突。
//
// 步骤 1：只做导入（不写状态文件）
// 步骤 2：单独刷新状态文件
import { readFileSync } from 'node:fs'

import { libraryDir, upsertLibrary } from '../../lib/config.js'
import { importDdl } from '../../lib/dbimport.js'
import { writeState } from '../../lib/state.js'

const step = process.argv[2] ?? 'all'

if (step === 'all' || step === 'import') {
  const sql = readFileSync('dev/samples/sql/multi-schema.sql', 'utf8')
  const title = '演示数据库'
  const libId = `db-${Buffer.from(title).toString('hex').slice(0, 8)}`

  const r = await importDdl({ sqlText: sql, dataDir: libraryDir(libId), title })

  upsertLibrary({
    library_id: r.library_id,
    library_path: `数据库：${title}`,
    data_dir: r.data_dir,
    library_class: 'small',
    depth: 'standard',
    allow_slice: true,
    files: r.tables,
    chunks: r.chunks,
    partitions: r.domains,
    total_bytes: 0,
    schema_version: 1,
    built_at: new Date().toISOString(),
    elapsed_ms: r.elapsed_ms,
    kind: 'database',
    dialect: 'postgres',
    source: 'text',
  })
  console.log(`导入完成：${r.library_id}  ${r.tables} 表 / ${r.domains} 域 / ${r.chunks} 片段`)
}

if (step === 'all' || step === 'state') {
  const st = writeState({ withTrees: true })
  console.log(`状态文件已刷新：${st.path}（${st.library_count} 个库）`)
}
