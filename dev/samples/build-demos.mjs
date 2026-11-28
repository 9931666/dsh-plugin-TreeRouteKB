// 把三档演示库建进工作区内的索引目录，供界面上查看效果。
process.env.TRKB_HOME = 'F:/AI/DSH/TreeRouteKB/samples/.trkb-demo'

import { init, status } from '../lib/tree.js'

const BASE = 'F:/AI/DSH/TreeRouteKB/samples'

const results = []
for (const tier of ['small', 'middle', 'large']) {
  const r = await init({
    libraryPath: `${BASE}/${tier}`,
    depth: 'standard',
    allowSlice: true,
    forceClass: tier,
  })
  results.push({ tier: r.library_class, files: r.files_indexed, chunks: r.chunks, partitions: r.partitions })
}

console.log('已建库：')
for (const r of results) {
  console.log(`  ${r.tier.padEnd(6)} 文件${r.files} 片段${r.chunks} 分区${r.partitions}`)
}

const st = status()
console.log(`\n当前共 ${st.library_count} 个库`)
console.log(`索引根目录：${st.trkb_root}`)
