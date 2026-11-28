# TreeRouteKB · 树途资料库

> **把有明确结构的资料变成 AI 可以逐层导航的地图。**

[English](README.en.md) | **简体中文**

---

## 这是什么

**主打场景：数据库地图。**

给 AI 一份陌生的数据库结构，它只能靠猜表名、写错 SQL、反复试错。
TreeRouteKB 把 schema 变成一棵可导航的树，让 AI 直接知道该查哪张表、怎么 join。

```
trkb_db_import({ dialect: "postgres", host, user, database, title: "电商系统" })
        ↓
电商系统
├── 订单域   能力：下单、支付、退款
│   ├── orders（约 830.0k 行）
│   ├── order_items（约 2.4M 行）
│   └── refunds（约 18.0k 行）
├── 商品域   能力：库存、类目、价格
│   └── products（约 3.2k 行）
└── 视图与函数
    └── v_customer_orders   用途：累计、求和 | 来源于 customers、orders
        ↓
trkb_query({ question: "订单里买了什么商品" })
        ↓
导航：订单主表 → order_items
关联：order_id → orders(id)
      product_id → products(id)
```

**不用猜，直接知道表怎么连。**

### 为什么做这个

没人会去背 50 张表的结构。但接手项目、改需求、排查数据问题时，
又必须知道表和表怎么连。

这是一个工具应该解决的问题——**而且不存在「学会就不需要」的悖论**。

### 次要场景：文件资料库

也支持把文档目录建成同样的分层导航，适用于几百 MB 以上的大型资料库，
或接手别人留下的资料库。

**不适合**：自己整理过的小型笔记库。那种情况下整理本身就已经解决了问题。

## 支持的能力

### 数据库地图

| 能力 | 说明 |
|---|---|
| MySQL / PostgreSQL | 两种方言都支持 |
| 贴入 DDL | `mysqldump --no-data` 或 `pg_dump --schema-only` 的输出 |
| 直连拉取 | 自动调用本机 `mysqldump` / `pg_dump`，**零依赖** |
| 表规模估算 | 地图上标出 `orders（约 830.0k 行）`，判断该不该加索引 |
| 视图解析 | 提取来源表与语义（SUM→累计、COUNT→统计） |
| 存储过程 / 函数 | 只取签名 |
| 多 schema | 单 schema 两层，多 schema 自动插一层 |
| 关联扩展 | 问「订单和支付怎么关联」时同时返回两张表 |

### 文件资料库

Markdown、纯文本、Word（`.docx`）、源代码、Skill 包。

## 性能与依赖

- **零第三方运行时依赖**：只用 Node.js 标准库
- SQLite 用 `node:sqlite`（Node 22+ 内置）
- `.docx` 用内置 ZIP 解析
- 数据库连接复用系统命令行客户端，不引入驱动
- 中文检索用应用层 bigram 分词（FTS5 自带分词器对中文完全无效）

## 快速开始

```bash
# 1. 在 DSH 插件管理器里作为本地 bundle 安装

# 2. 建数据库地图（直连）
trkb_db_import({ dialect: "mysql", host: "127.0.0.1", user: "root", database: "shop", title: "电商系统" })

# 或者贴入 DDL
trkb_db_import({ sql_text: "CREATE TABLE users (...)", title: "电商系统" })

# 3. 提问
trkb_query({ question: "订单和退款是怎么关联的" })

# 4. 检查环境
trkb_db_check()
```

也可以直接对 AI 说：「这是我的数据库结构，帮我建一个地图」然后贴入 SQL。

## 界面

安装后在左侧栏出现「树途资料库」入口：

- 库列表区分「文件」与「数据库」，数据库库显示表数、域数、导入方式
- 数据库地图的树可展开：schema → 业务域 → 表
- 文件库的树可展开，**单击预览内容，双击在资源管理器定位**
- 文件名筛选、全部展开/收起

## 已知限制

1. 只做**结构**解析，**不执行任何 SQL**，不读取数据行
2. `.pdf` / `.doc` 文件资料需要外部工具，当前只留接口
3. 不支持图片、压缩包、音视频、Excel、PowerPoint
4. 每次导入都是全量重建，不支持增量同步表结构
5. 表规模用的是数据库的估算值（`information_schema` / `pg_class`），不是精确 `count(*)`
6. 单个汉字的查询可能命中不佳，建议用两字以上的词

## 文档

- [docs/DETAIL.md](docs/DETAIL.md) —— 插件详情页
- [documents/POSITIONING.md](documents/POSITIONING.md) —— 产品定位与论证
- [documents/HANDOFF.md](documents/HANDOFF.md) —— 开发交接文档
- [documents/EXPERIMENT-LOG.md](documents/EXPERIMENT-LOG.md) —— 对照实验记录

## 致谢

设计参考了 `cankao/` 下的开源项目：docshelf-mcp、knowledge-vault、dsh-kb-lite、
dsh-knowledge-lite、dsh-static-kb、local-knowledge-base。

**本原型不 fork 任何一个仓库**，只借鉴了目录扫描、索引生成、插件工具绑定、
manifest 治理的思路。

## 许可

MIT
