# GitHub 仓库设置

> 建仓库时把这些直接复制粘贴到对应位置。

---

## 仓库名

```
TreeRouteKB
```

---

## 简介（Description）

**英文（GitHub 主页显示的应该是这个）：**

```
Routing-first local knowledge navigation for AI agents. Build a layered navigation map over your documents, let the AI dereference it layer by layer, and read only what it needs. Zero dependencies.
```

**中文（如果需要）：**

```
面向 AI Agent 的路由优先本地知识导航。为资料库生成分层导航图，AI 逐层解引用、按需读取，把检索的 token 消耗压到最低。零依赖。
```

---

## 标签（Topics）

> GitHub Topics 只能用**小写英文 + 连字符**，不能用中文。最多 20 个。

```
dsh-plugin
deepseek-harness
local-knowledge-base
knowledge-management
rag
retrieval-augmented-generation
bm25
sqlite-fts5
agent-tools
document-navigation
hierarchical-index
chinese-nlp
nodejs
zero-dependency
metering
plugin
```

**逐个粘贴（GitHub 会自动拆成多个标签）：**

```
dsh-plugin, deepseek-harness, local-knowledge-base, knowledge-management, rag, retrieval-augmented-generation, bm25, sqlite-fts5, agent-tools, document-navigation, hierarchical-index, chinese-nlp, nodejs, zero-dependency, plugin
```

---

## 网站（Website）

留空，或填你的 DSH 插件市场页面。

---

## 初始提交命令

```bash
# 在 F:\AI\DSH\TreeRouteKB 目录下执行

git init
git add .
git commit -m "feat: TreeRouteKB v0.1.0 初始原型

- 路由优先的本地知识导航：虚拟分区 + 分层 manifest + 逐层解引用
- 零依赖实现：Node 标准库 + node:sqlite + 内置 docx 解析
- 中文感知 bigram 分词（FTS5 内置分词器对中文无效）
- 索引外置到 ~/.trkb/，原始资料目录零写入
- DSH 插件：trkb_init / trkb_query / trkb_status + 侧边栏面板
- 对照实验记录：小语料上路由未达 token 目标，已如实记录"

git branch -M main
git remote add origin https://github.com/<你的用户名>/TreeRouteKB.git
git push -u origin main
```

---

## 建议的 Release 说明（v0.1.0）

```markdown
# TreeRouteKB v0.1.0 — 首个可用原型

## 这是什么

路由优先的本地知识导航插件：不把资料灌进对话，而是给 AI 一张分层导航图，
让它逐层解引用、按需读取。索引外置，原始资料目录零写入。

## 已实现

- 目录扫描与格式归一化（Markdown / 纯文本 / Word / 代码 / Skill 包）
- 中文感知 bigram 分词 + SQLite FTS5 全文索引
- 虚拟分区聚类与分层 manifest 生成
- DerefTree 路由查询，附带完整导航审计
- 扁平 RAG 对照组（`mode: "both"` 可并排对比）
- DSH 插件工具与侧边栏面板

## 已知问题

**核心收益尚未在真实语料上验证。**

在 3 MB 代码语料上实测：token 比值 1.19、召回覆盖 0.425，未达设计目标
（目标为 ≤ 0.60 与 ≥ 0.90）。原因是该语料分区过少、语义边界混乱，
路由无法有效收窄候选。

详见 EXPERIMENT-LOG.md。

## 不包含

增量更新、断点续跑、冻结快照、MCP 适配器、多库挂载、
路由调度器、向量召回、PDF/.doc 解析。

详见 DEFERRED.md。

## 安装

在本仓库目录下，通过 DSH 插件管理器作为本地 bundle 安装。
```

---

## 关于 `cankao/` 目录

**当前 `.gitignore` 里排除了 `cankao/`**，因为它是 6 个开源参考包，体积不小。

如果你希望仓库自包含，删掉 `.gitignore` 里这两行：

```
# 参考源码包（体积大，按需单独下载）
cankao/
```

**但请注意**：这些是第三方代码，各自有不同的许可证（MIT 等），
提交进你的仓库前建议逐个核对 LICENSE 兼容性。
