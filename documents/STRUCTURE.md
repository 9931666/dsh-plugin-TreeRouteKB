# 工作区结构说明

进这个目录先看这份，免得放错文件。

```
TreeRouteKB/
├── index.js              ← 插件入口（Host 侧）：注册三个工具
├── client.js             ← 插件入口（Client 侧）：侧边栏面板
├── cordis.patch.yml      ← 插件注册声明
├── package.json          ← 包清单
├── icon.svg              ← 插件图标
├── lib/                  ← 插件源码（改动只发生在这里）
│   ├── tokenize.js       分词、切块、token 估算
│   ├── scanner.js        目录扫描 + 格式归一化（含 docx 解析）
│   ├── store.js          SQLite FTS5 存储层
│   ├── keywords.js       关键词提取
│   ├── partition.js      分区、体量分级、路由参数
│   ├── clustering.js     叶子组划分
│   ├── build.js          建库流水线
│   ├── route.js          DerefTree 路由引擎
│   ├── flat.js           扁平 RAG 对照组
│   ├── config.js         库注册表与路径
│   ├── tree.js           对外统一门面
│   └── host.js           宿主包解析兼容层
├── locale/               ← 插件多语言文案
│   ├── zh.json
│   └── en.json
├── docs/                 ← 插件详情页（安装后在插件详情里展示）
│   └── DETAIL.md
├── documents/            ← 工程文档（给人看的，不进插件包）
│   ├── v0-SCOPE.md       范围定义、协议规范
│   ├── DEFERRED.md       暂缓功能决策存档
│   ├── EXPERIMENT-LOG.md 对照实验记录（含未达标结论）
│   └── REPO-SETUP.md     GitHub 仓库设置说明
├── samples/              ← 三档演示库（用于看效果，可随时删）
│   ├── small/
│   ├── middle/
│   └── large/
├── cankao/               ← 参考资料（第三方源码 + 企划书原件）
│   ├── dsh/              6 个 DSH 相关参考包
│   ├── mcp-common/       2 个 MCP 参考包
│   └── TreeRouteKB-v0.1.docx  原始企划书
├── README.md             ← 中文说明（GitHub 默认显示）
├── README.en.md          ← 英文说明
└── LICENSE
```

## 三类文件的区别

| 位置 | 是什么 | 要不要进 Git | 改动频率 |
|---|---|---|---|
| 仓库根 + `lib/` + `client.js` | **插件代码** | ✅ 必须 | 高 |
| `docs/` | 插件详情页文案 | ✅ 必须 | 低 |
| `documents/` | 工程文档 | ✅ 建议 | 中 |
| `samples/` | 演示库 | ⚠️ 可选 | 低 |
| `cankao/` | 第三方参考源码 | ❌ 已排除 | 从不 |

## 常用命令

```bash
# 建库（在对话里）
trkb_init({ library_path: "F:/你的资料", depth: "standard", allow_ai_slice: true })

# 查询
trkb_query({ question: "你的问题", mode: "route" })

# 看所有库状态
trkb_status()
```

## 演示库说明

`samples/` 下三档都只有几个文件，**故意做得很小**，用来快速看效果：

- `small/` —— 算法笔记（含一份长文档，能看出切片差异）
- `middle/` —— 数据库 + 前端两个主题
- `large/` —— 网络 + 写作 + 一个 Skill 包

建这些库时要用 `forceClass` 参数强制档位，否则体量太小会全被判成 small：

```js
// small 库
init({ libraryPath: ".../samples/small", forceClass: "small" })
// middle 库
init({ libraryPath: ".../samples/middle", forceClass: "middle" })
// large 库
init({ libraryPath: ".../samples/large", forceClass: "large" })
```
