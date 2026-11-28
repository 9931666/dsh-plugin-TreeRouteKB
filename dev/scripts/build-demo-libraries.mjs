// 把 demo-libraries 下的三个演示库建进真实索引目录 ~/.trkb
//
// 这三个库故意做得很小：只用来验证面板能否列出库、展开文档树、
// 点击文件打开资源管理器，不承载检索质量评估。
import { init, status } from '../../lib/tree.js'

const BASE = 'F:/AI/DSH/TreeRouteKB/dev/demo-libraries'

const libraries = [
  { dir: '资料库A', label: '资料库A（算法/数据库/网络）' },
  { dir: '资料库B', label: '资料库B（写作/前端/技能包）' },
  { dir: '资料库C', label: '资料库C（工程实践/运维）' },
]

for (const { dir, label } of libraries) {
  const result = await init({
    libraryPath: `${BASE}/${dir}`,
    depth: 'standard',
    allowSlice: true,
  })
  console.log(`${label}`)
  console.log(`  库 ID ${result.library_id}  分类 ${result.library_class}`)
  console.log(`  文件 ${result.files_indexed} / 片段 ${result.chunks} / 分区 ${result.partitions}`)
}

const st = status()
console.log(`\n索引根目录：${st.trkb_root}`)
console.log(`共 ${st.library_count} 个库：`)
for (const l of st.libraries) {
  console.log(`  ${l.library_id}  ${l.library_path}  ${l.library_class}  文件${l.files} 分区${l.partitions}`)
}
