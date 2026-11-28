# TreeRouteKB 交接文档

> **给下一个对话看的。** 读完这份就能接上进度，不需要翻聊天记录。
> 生成时间：2026-11-28 晚

---

## 一、这个项目是什么

**TreeRouteKB（树途资料库）是一个 DSH 插件：把有明确结构的资料变成 AI 可以逐层导航的地图。**

### 当前主打：数据库地图

用户给一份数据库结构（贴 `CREATE TABLE` 或直连 MySQL/PG），插件把它变成一棵可路由的树：

```
电商系统
├── 订单域   能力：下单、支付、退款
│   ├── orders（约 830.0k 行）    订单主表，记录下单与状态流转
│   ├── order_items（约 2.4M 行）  订单明细行
│   └── refunds（约 18.0k 行）     退款申请与处理
├── 商品域   能力：库存、类目、价格
│   └── products（约 3.2k 行）
└── 视图与函数
    └── v_customer_orders   中文说法：客户、订单 | 用途：累计、求和
```

之后 AI 问「订单里买了什么商品」，直接得到：

```
导航：订单主表 → order_items
关联：order_id → orders(id)
      product_id → products(id)
```

**不用猜表名，不用反复试错 SQL。**

### 次要场景：文件资料库

保留但不再是主打。适用于几百 MB 以上的大型文档库，或接手别人的资料库。

---

## 二、为什么定位改了（重要背景）

**上一版定位是「省 token 的文件知识库」，被证明在小体量场景不成立。**

两个硬事实：
1. 用户整理资料的过程中，自然就知道了「该把哪份给 AI」，整理完就不需要工具了
2. 3 MB 语料实测，路由的 token 开销是扁平检索的 **1.19 倍**（更贵）

**数据库方向没这个问题**：没人会去背 50 张表的结构，但交接项目、改需求时必须知道表怎么连。而且这个价值**不会因为「学会」而消失**。

完整论证见 [POSITIONING.md](./POSITIONING.md)。

---

## 三、当前完成度

### 5 个工具（全部可用）

| 工具 | 作用 |
|---|---|
| `trkb_db_import` | 建数据库地图。支持贴 DDL 或直连 MySQL/PG |
| `trkb_db_check` | 检查本机有没有 mysqldump / pg_dump |
| `trkb_init` | 建文件资料库 |
| `trkb_query` | 查询，`mode: route / flat / both` |
| `trkb_status` | 查看所有库状态 |

### 面板（左侧栏「树途资料库」）

- 库列表区分「文件」和「数据库」两类，显示不同指标
- 数据库库显示：表/域数量、视图与函数数、导入方式
- 文档树可展开收起，**单击预览文件内容，双击在资源管理器定位**
- 文件名筛选、全部展开/收起
- 顶部统计按类型拆开

### 数据库解析能力

| 能力 | 状态 |
|---|---|
| MySQL DDL | ✅ |
| PostgreSQL DDL | ✅ |
| 表、字段、主键、外键、注释 | ✅ |
| 表规模估算（只读元数据） | ✅ 直连时有 |
| 视图（含语义线索提取） | ✅ |
| 存储过程 / 函数签名 | ✅ |
| 多 schema 分层 | ✅ |
| 直连拉取（mysqldump / pg_dump） | ✅ 零依赖 |
| 中英术语桥接（products↔商品） | ✅ |

---

## 四、代码结构

```
TreeRouteKB/
├── index.js              Host 入口：5 个工具 + 3 个 HTTP 路由
├── client.js             面板（左侧栏 + 主面板）
├── lib/
│   ├── dbddl.js          SQL DDL 解析（MySQL/PG 双方言）
│   ├── dbimport.js       数据库建图（枢纽表+星形分组）
│   ├── dbconnect.js      直连拉取（调命令行，零依赖）
│   ├── route.js          路由引擎（标签匹配 + 关联扩展）
│   ├── expand.js         查询扩展（同义词/疑问词剥离）
│   ├── store.js          SQLite FTS5 存储
│   ├── state.js          状态文件（给面板读）
│   ├── tokenize.js       中文 bigram 分词
│   ├── scanner.js        文件扫描 + docx 解析
│   ├── keywords.js       关键词提取
│   ├── partition.js      文件库分区
│   ├── clustering.js     叶子组划分
│   ├── build.js          文件库建库
│   ├── flat.js           扁平对照组
│   ├── render.js         AI 友好的结果渲染
│   ├── config.js         库注册表与路径
│   ├── tree.js           文件库门面
│   └── host.js           宿主包解析兼容层
├── documents/            工程文档（见第七节）
├── samples/sql/          DDL 测试样例（MySQL/PG/多 schema）
├── samples/必读文档      三档文件库演示
├── scripts/              测试与工具脚本
└── cankao/               第三方参考源码（已 gitignore）
```

---

## 五、几个关键设计决策（踩过的坑）

### 1. 面板数据走 HTTP 路由，不走 host.call

**踩坑**：Client 半取不到稳定的 Host RPC 通道（`host.call`），试过 `ctx.get('host')`、Remote 服务注册都不稳定。

**解法**：Host 注册只读 HTTP 路由，面板用普通 `fetch`：
- `GET /trkb/state.json` — 库列表 + 树
- `GET /trkb/reveal?path=` — 资源管理器定位
- `GET /trkb/file?path=&limit=` — 文件预览

**必须注意**：`useWebServer` 要写进 `export const inject = ['tools', 'webServer']`，否则报 `cannot get property "webServer" without inject`。

**另一个坑**：`ctx.effect()` 接收的是**清理函数**，不是注册函数。注册要直接调用并接住返回的 disposer。

### 2. 中文分词必须自己做

FTS5 自带的 unicode61 分词器**对中文完全无效**（「红黑树」命中 0 条）。
实测三种方案后选**应用层 bigram**：

| 方案 | 红黑树 | 二叉树 | 平衡 |
|---|---|---|---|
| unicode61 | 0 | 0 | 0 |
| trigram | 1 | 0 | 0 |
| **bigram** | **1** | **1** | **1** |

### 3. 路由打分：标签质量 > 命中数量

**踩坑**：早期按「命中标签个数」打分，结果「客户档案」6 个标签都含"客户"，
碾压了「视图与函数」的 1 个精确命中"累计"。

**解法**：按**最佳单标签匹配质量**打分，同时返回 `count`（命中面广度）用于同分时区分。

### 4. 数据库分组不能用连通分量

**踩坑**：电商系统 5 张表全连着，用外键连通分量分组结果全挤进一个域，地图没层次。

**解法**：**枢纽表 + 星形归属** —— 被引用多的表当枢纽，其他表归属到能到达的第一个枢纽。
现在会自然裂成「用户」「订单」「商品」三个域。

### 5. 关联扩展要注意中英鸿沟

**踩坑**：用户问「订单和支付怎么关联」，表名是 `payments`，
最初写的过滤条件是「查询里要出现表名」，永远不成立。

**解法**：用候选表**自己的内容**与查询做相关性判断，而不是比表名。
另外加了 `EN_CN_TERMS` 中英桥接表。

### 6. 索引外置，沙箱会拦

索引写在 `~/.trkb`（实际是 `F:\AI\.DSH\home\trkb`），**在工作区外**。
受限模式下写入会 `EPERM`，需要一次 `danger-full-access` 提权。

---

## 六、还有哪些没做

按"运行轻、能力丰富"的原则排优先级：

| 项 | 说明 | 优先级 |
|---|---|---|
| **表内容抽样预览** | 看一眼数据长什么样（只读几行） | 高 |
| **ER 图可视化** | 现在是文本树，可以画带连线的图 | 中 |
| **SQLite 支持** | 小型项目常见 | 中 |
| **索引与慢查询线索** | 从 schema 推断哪些查询可能慢 | 中 |
| 文件库的对照实验 | 需要真实语料（用户要整理，体量小） | 低 |
| 增量更新 | 目前全量重建 | 低 |
| MCP 适配器 | 第二出口 | 低 |

### 明确不做的（写进插件介绍）

执行用户 SQL、读数据行、实时同步表结构、多用户权限、云同步、DDL 变更。

理由：超出「结构地图」的职责，且都是高风险或低收益。

---

## 七、文档索引

| 文件 | 内容 |
|---|---|
| [POSITIONING.md](./POSITIONING.md) | **产品定位与论证**，含为什么放弃"省 token"叙述 |
| [v0-SCOPE.md](./v0-SCOPE.md) | 早期范围定义（部分已被 POSITIONING 取代） |
| [DEFERRED.md](./DEFERRED.md) | 暂缓功能的决策存档 |
| [EXPERIMENT-LOG.md](./EXPERIMENT-LOG.md) | 对照实验记录，**含失败结论** |
| [STRUCTURE.md](./STRUCTURE.md) | 工作区目录说明 |
| [REPO-SETUP.md](./REPO-SETUP.md) | GitHub 仓库设置 |

---

## 八、怎么验证功能正常

```bash
# 数据库解析（MySQL + PG）
node scripts/test-ddl.mjs

# 数据库建图 + 路由
node scripts/test-dbmap.mjs

# 端到端：建库 → 查询
node scripts/test-db-e2e.mjs

# 完整 schema（视图 + 存储过程 + 表规模）
node scripts/test-full.mjs

# 多 schema
node scripts/test-multi-schema.mjs

# 建立演示数据库库（供面板查看）
node scripts/make-demo-db.mjs all
```

**注意**：涉及写 `~/.trkb` 的脚本需要提权运行（工作区外）。

---

## 九、下一步建议

**最该先做的**：拿用户真实的 MySQL 库试一次。

用户后面要自己搭服务器，肯定有真实 schema。真实数据的表名、注释风格、
关联复杂度都和测试样例不同，能暴露的问题最有价值。

**第二优先**：表内容抽样预览。让 AI 看到几行真实数据，
对判断字段含义（尤其是没有注释的库）帮助很大。

**第三优先**：ER 图可视化。现在文本树已经能用了，但图形化对推广更有说服力。

---

## 十、给下一个对话的提醒

1. **不要在 3 MB 小语料上做 token 收益的调优**——样本太小，结论不可信
2. **中文检索已经解决**，不要重新引入分词库
3. **保持零运行时依赖**——这是这个项目的卖点之一
4. **改完代码要重新加载插件**：
   ```
   plugin_manager set_bundle @local/tree-route-kb enabled=false
   plugin_manager set_bundle @local/tree-route-kb enabled=true
   ```
5. **用户积分要过期**，如果还有额度就多做功能，不必拘谨
6. **改动要跑对应测试脚本**，不要凭感觉说"应该没问题"
