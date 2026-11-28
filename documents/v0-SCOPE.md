# TreeRouteKB v0 范围定义

> 本文档是**开工依据**。凡是这里没写的，就是 v0 不做。
> 暂缓项见 [DEFERRED.md](./DEFERRED.md)。
>
> 版本：v0.1 冻结
> 日期：2026-11-28

---

## 一、一句话定位

**TreeRouteKB（树途知识库）是一个"路由优先"的本地知识导航插件：不把资料灌进对话，而是给 AI 一张分层导航图，让它逐层按需读取。**

产品价值按体量分档：

| 体量 | 定位 | 对外文案 |
|---|---|---|
| **Small**（≤ 几十 MB） | **透明性 / 演示 / 入门** | "看得到 AI 每一步读了什么、为什么选这个分支" |
| **Middle**（几百 MB ~ 数 GB） | **性能收益出现** | "省 token 从这一档开始明显" |
| **Large**（≥ 10 GB） | **唯一可行方案** | "这个体量下，不靠路由基本跑不动" |

---

## 二、核心工具（只有三个）

### 2.1 `trkb_init` — 建库 / 重建

```
trkb_init({ library_path, depth?: 'quick'|'standard'|'deep', allow_ai_slice?: boolean })
```

**录入深度旋钮**（解决"首次建库要等很久"的劝退问题）：

| 深度 | AI 做什么 | 10GB 预估耗时 |
|---|---|---|
| `quick` | 只按目录结构 + 文件名聚类，不读正文 | 分钟级 |
| `standard`（默认） | 读每份文件前 N 行做摘要 + 归一化 | 几十分钟 |
| `deep` | 读全文生成能力标签 | 数小时 |

**AI 切片开关 `allow_ai_slice`**（默认 `true`）：

| 取值 | 行为 | 适用 |
|---|---|---|
| `true`（默认） | 长文档按 1200 字切成多个片段分别索引 | 检索更精准，但同一份文件可能在结果里出现多次 |
| `false` | 整份文件作为一个片段索引 | 结果里一份文件只出现一次，适合"要整篇"的场景 |

实测差异（4 个文件的演示库）：开启后 6 个片段，关闭后 4 个片段。

**档位覆盖 `forceClass`**（仅内部用，给演示库）：

`small` / `middle` / `large`。演示库文件太少会被自动判成 small，
需要这个参数强制档位才能看到对应行为。

**行为**：
1. 分片扫描目录树（防内存溢出）
2. 归一化：按格式解出纯文本
3. 写入 SQLite FTS5 全文索引
4. 聚类为虚拟分区
5. 自底向上生成分层 manifest
6. 写根图 RootMap

**输出**：文件数、跳过数、分区数、耗时、索引路径。

### 2.2 `trkb_query` — 路由查询

```
trkb_query({ question, library_id?, mode?: 'route'|'flat'|'both', max_depth?: number })
```

**`mode`**：
- `route`（默认）：分层路由导航
- `flat`：扁平 RAG 对照组
- `both`：并排对比（用于验证实验）

**返回结构**（审计透明是核心卖点）：
```json
{
  "source": "trkb",
  "mode": "route",
  "navigation_path": [
    { "level": 0, "node": "root", "candidates": ["分区A", "分区B"], "chosen": "分区A",
      "reason": "trigger_hint 命中「树结构」", "confidence": 0.82 }
  ],
  "hits": [
    { "path": "notes/xxx.md", "snippet": "...", "score": 12.3, "partition": "算法与数据结构" }
  ],
  "tokens_used": 2341,
  "fallback": null
}
```

### 2.3 `trkb_status` — 库状态

```
trkb_status({ library_id? })
```

返回：库列表、体量、文件数、分区数、索引时间、schema_version。

---

## 三、支持的文件格式

### 3.1 开箱即用（内置，零依赖）

| 类型 | 扩展名 | 处理方式 |
|---|---|---|
| Markdown | `.md` `.markdown` | 原文直读 + 按标题切块 |
| 纯文本 | `.txt` `.text` | 原文直读 + 按分段切块 |
| Word 新版 | `.docx` | **标准库 zipfile + XML 解正文** |
| 源代码 | `.py .cpp .h .js .ts .java .rs .go .c .cs .rb .php .sh .sql .json .yaml .yml .toml .xml .html .css` | 原文直读，按段落切块 |
| Skill 包 | 含 `SKILL.md` 的目录 | 整包识别为一个索引单元 |
| RST | `.rst` | 原文直读 |

### 3.2 可选（用户自装工具即启用）

| 类型 | 扩展名 | 依赖 | v0 状态 |
|---|---|---|---|
| PDF | `.pdf` | `pymupdf4llm` 或 `pdftotext` | **接口做好，v0.1 后期启用** |
| Word 旧版 | `.doc` | `antiword` | **接口做好，v0.1 后期启用** |

### 3.3 明确不支持（写进插件介绍）

图片、扫描件、压缩包、音视频、二进制、数据库文件、超大单文件（> 10 MB）、Jupyter、LaTeX、Excel、PowerPoint。

---

## 四、技术选型

| 组件 | 选型 | 理由 |
|---|---|---|
| 运行时 | **Node.js**（DSH 插件原生） | DSH 插件就是 Node 模块 |
| 全文索引 | **SQLite FTS5** | 零额外依赖，成熟，BM25 内置 |
| SQLite 驱动 | `node:sqlite`（Node 22+ 内置） | **零依赖**，DSH 要求 Node ≥ 22.19 |
| 索引导出 | `~/.trkb/libraries/<library_id>/` | 原始资料零写入 |
| 配置持久化 | 插件 Config（DSH Loader） | 遵循 DSH 规范 |

**关键决策：不引入任何第三方运行时依赖。** 全部用 Node 标准库实现。

### 4.1 中文分词（实测决定）

`node:sqlite` 的 FTS5 自带分词器**不能处理中文**，实测结果：

| 方案 | 红黑树 | 二叉树 | 中序遍历 | 树 | 平衡 |
|---|---|---|---|---|---|
| A. unicode61 默认 | 0 | 0 | 0 | 0 | 0 |
| B. trigram | 1 | 0 | 1 | 0 | 0 |
| **C. 应用层 bigram** | **1** | **1** | **1** | 0 | **1** |

**决定采用方案 C**：入库与查询时都由应用层把中文切成**二元组（bigram）**，用空格连接后存入 FTS5；查询词同样切分，用 `OR` 连接。

- 中文："红黑树" → `红黑 黑树`
- 混合："React 组件" → `React 组件`
- 单字查询（如"树"）bigram 无法命中，属于已知限制，改用 `trkb_query` 的 `flat` 模式或前缀匹配兜底。

---

## 五、架构

```
TreeRouteKB (DSH bundle)
├── index.js               Host 插件：注册 trkb_init / trkb_query / trkb_status
├── client.js              前端插件：左侧栏面板 + 主面板
├── lib/
│   ├── scanner.js         目录扫描 + 指纹
│   ├── normalize.js       格式归一化（md/txt/docx/code/skill）
│   ├── store.js           SQLite FTS5 读写
│   ├── partition.js       简单聚类（关键词 + 目录）
│   ├── manifest.js        manifest 生成与读取
│   ├── route.js           DerefTree 路由
│   ├── flat.js            扁平 RAG 对照组
│   └── config.js          库配置持久化
├── locale/{en,zh}.json
├── icon.svg
├── docs/DETAIL.md
└── cordis.patch.yml
```

---

## 六、manifest 协议（v0 冻结）

```jsonc
{
  "schema_version": 1,
  "library_id": "wB9x...",          // 库命名空间
  "node": {
    "id": "uuid-v4",                // 稳定 UUID，与路径无关
    "node_type": "root|partition|leaf_group",
    "library_class": "small|middle|large",
    "path": null,                   // 分区节点无物理路径
    "version": 1,
    "last_validated": "2026-11-28T10:00:00Z",
    "capability": ["树结构", "数据结构"],   // 能力标签：这个分支能支撑哪类思考
    "exclude": ["前端UI"],                 // 排除标签
    "trigger_hint": ["二叉树", "红黑树"],   // 触发关键词
    "priority": 50,
    "self_token_est": 180,          // 本 manifest 自身 token 预估
    "byte_size_hint": 0,
    "fallback": { "mode": "pure_route", "threshold": 0.4 },
    "children": [
      { "id": "...", "child_node_type": "partition", "manifest_path": "nodes/<id>.json",
        "title": "算法与数据结构", "self_token_est": 160 }
    ]
  }
}
```

**根图 RootMap** 是特殊节点：`node_type: "root"`，只含顶级分区入口，**预算上限 300~1000 token**。

**分层信息配额**：
- 根层：仅顶级分区入口 + 能力概括 + 排除范围 + 触发提示，**禁止案例/论证/细节**
- 中间层：增加领域主题、典型思考路径、资料簇特征
- 叶子组：允许样本摘要、片段指针

---

## 七、v0 验收硬指标

做完要拿数据说话，**不能"感觉还行"**：

| 指标 | 基线（扁平 RAG） | TreeRouteKB 目标 | 如何测 |
|---|---|---|---|
| **查询 token 消耗** | 100% | **≤ 40%** | 同一批 query 对比返回 token 数 |
| **召回质量** | 基线 | **≥ 90%** | 20 条人工标注 query 看命中 |
| **可解释性** | 无 | **每条结果带导航路径** | 检查返回结构 |

**测试库**：用户真实资料（十几 GB 级）+ Small 演示库。

**注意**：Small 库可能测不出 token 优势（分母太小），**真正有说服力的必须用 Middle/Large 库测**。

---

## 八、明确不做（v0）

- 增量更新（全量重建，见 DEFERRED 1.1）
- 断点续跑（只做分片扫描）
- 冻结快照
- 边界情况与死指针检测
- MCP 适配器
- 多库挂载（配置里一个库）
- 路由调度器（模式二）
- 触发词倒排索引
- 向量召回
- 定时校验 / 文件变更监听
- 孤儿节点清理
- 跨库仲裁
- PDF / .doc 的实际解析（只做接口）

---

## 九、交付节奏

| 阶段 | 内容 | 产出 |
|---|---|---|
| **M1** | 骨架 + 扫描 + 归一化 + FTS5 | 能建库并全文检索 |
| **M2** | 分区 + manifest + 路由 | 能走通三层导航 |
| **M3** | 扁平 RAG 对照 + 对比报告 | 能证明效果 |
| **M4** | DSH 面板（侧栏 + 主面板） | 能在 GUI 里操作 |
| **M5** | 本地验证 + 发布 | 可安装 |

---

## 十、已知限制（写进插件介绍）

见 [DEFERRED.md 第六节](./DEFERRED.md#六极端情况不解决清单)。
