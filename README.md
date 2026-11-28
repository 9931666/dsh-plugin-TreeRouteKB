# TreeRouteKB · 树途资料库

> **把有明确结构的资料变成 AI 可以逐层导航的地图。**

[English](README.en.md) | **简体中文**

![树途资料库面板](docs/preview.png)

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
| MySQL / PostgreSQL / SQLite | 三种都支持 |
| 贴入 DDL | `mysqldump --no-data` 或 `pg_dump --schema-only` 的输出 |
| 直连拉取 | 自动调用本机 `mysqldump` / `pg_dump`，**零依赖** |
| SQLite 直接读文件 | 传 `.db` 路径即可，**不需要装任何客户端** |
| 表规模估算 | 地图上标出 `orders（约 830.0k 行）`，判断该不该加索引 |
| 视图解析 | 提取来源表与语义（SUM→累计、COUNT→统计） |
| 存储过程 / 函数 | 只取签名 |
| 多 schema | 单 schema 两层，多 schema 自动插一层 |
| **双向关联** | 问「A 和 B 怎么关联」直接给出可照抄的 JOIN 链路，含反向关联 |
| **隐式关联推断** | 没有外键约束的库，按 `<表名>_id` 命名约定推断，并标明是推断的 |
| **索引与慢查询线索** | 缺索引的外键列、低区分度索引、冗余索引 |
| 中英术语桥接 | `orders` ↔ 订单、`v_daily_sales` ↔ 每天销售额 |

### 文件资料库

Markdown、纯文本、Word（`.docx`）、源代码、Skill 包。

## 工具一览

| 工具 | 作用 |
|---|---|
| `trkb_db_import` | 建数据库地图（贴 DDL / 直连 / 读 SQLite 文件） |
| `trkb_query` | 提问，返回导航路径 + 关联链路 + 命中内容 |
| `trkb_db_analyze` | 索引与慢查询线索分析 |
| `trkb_db_sample` | 抽样看几行真实数据（**唯一会读数据行的功能，默认不用**） |
| `trkb_db_check` | 检查本机数据库客户端 |
| `trkb_init` / `trkb_status` | 文件资料库建库与库状态 |

## 性能与依赖

- **零第三方运行时依赖**：只用 Node.js 标准库
- SQLite 用 `node:sqlite`（Node 22+ 内置），读取 `.db` 文件无需任何客户端
- `.docx` 用内置 ZIP 解析
- 数据库连接复用系统命令行客户端，不引入驱动
- 中文检索用应用层 bigram 分词（FTS5 自带分词器对中文完全无效）

## 快速开始

### 安装

```bash
dsh plugin --profile <你的profile> add @y9931666/dsh-plugin-treeroute-kb
```

装完**重启 DSH、刷新页面**，左侧栏会出现「树途资料库」入口。

### 用起来

```bash
# 建数据库地图（三选一）

# 1. SQLite：直接给文件路径，零安装
trkb_db_import({ file_path: "D:/data/shop.db", title: "小店" })

# 2. 直连 MySQL / PostgreSQL
trkb_db_import({ dialect: "mysql", host: "127.0.0.1", user: "root", database: "shop", title: "电商系统" })

# 3. 贴入 DDL
trkb_db_import({ sql_text: "CREATE TABLE users (...)", title: "电商系统" })

# 提问
trkb_query({ question: "订单和订单明细是怎么关联的" })

# 看哪里可能有慢查询
trkb_db_analyze({ library_id: "电商系统" })
```

也可以直接对 AI 说：「这是我的数据库结构，帮我建一个地图」然后贴入 SQL。

## 界面

安装后在左侧栏出现「树途资料库」入口：

- 库列表区分「文件」与「数据库」，数据库库显示表数、域数、导入方式
- 数据库地图的树可展开：schema → 业务域 → 表
- 文件库的树可展开，**单击预览内容，双击在资源管理器定位**
- 文件名筛选、全部展开/收起

![文档树展开与内容预览](docs/screenshot-tree.png)

## 已知限制

1. 结构解析为主，**不执行任何 SQL**，不读取数据行
   （唯一例外是 `trkb_sample`：需用户明确要求、只读 3 行、**不落盘**）
2. `.pdf` / `.doc` 文件资料需要外部工具，当前只留接口
3. 不支持图片、压缩包、音视频、Excel、PowerPoint
4. 每次导入都是全量重建，不支持增量同步表结构
5. 表规模用的是数据库的估算值（`information_schema` / `pg_class`），不是精确 `count(*)`
6. 单个汉字的查询可能命中不佳，建议用两字以上的词
7. 索引分析是**静态推断**，不执行 EXPLAIN；结论是"值得检查的方向"，不是测出来的慢查询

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
