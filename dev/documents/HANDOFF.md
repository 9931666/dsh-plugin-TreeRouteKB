# TreeRouteKB 交接文档

> **给下一个对话看的。** 读完这份就能接上进度，不需要翻聊天记录。
> 最近更新：2026-11-28 深夜（关联图 / 索引分析 / 抽样 / SQLite 落地）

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

### 工具（全部可用）

| 工具 | 作用 |
|---|---|
| `trkb_db_import` | 建数据库地图。贴 DDL / 直连 MySQL·PG / 直接读 SQLite 文件 |
| `trkb_db_check` | 检查本机有没有 mysqldump / pg_dump |
| `trkb_db_analyze` | 索引与慢查询线索（缺索引外键、低区分度、冗余索引） |
| `trkb_db_sample` | 抽样预览几行真实数据（唯一会读数据行的工具，默认不用） |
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
| SQLite DDL（含 `.db` 文件直读） | ✅ |
| 表、字段、主键、外键、注释 | ✅ |
| 列级 UNIQUE / 独立 CREATE INDEX | ✅ |
| 表规模估算（只读元数据） | ✅ 直连时有 |
| 视图（含语义线索提取） | ✅ |
| 存储过程 / 函数签名 | ✅ |
| 多 schema 分层 | ✅ |
| 直连拉取（mysqldump / pg_dump） | ✅ 零依赖 |
| **双向关联图** | ✅ 落库到 `relations` 表，两个方向直接查 |
| **隐式关联推断** | ✅ `<表名>_id` 命名约定，可关闭 |
| **可照抄的 JOIN 链路** | ✅ `links` 字段直接给路径 |
| **索引与慢查询线索** | ✅ 静态推断，含最左前缀规则 |
| 中英术语桥接（products↔商品） | ✅ 统一在 `lib/terms.js` |

---

## 四、代码结构

```
TreeRouteKB/
├── index.js              Host 入口：7 个工具 + 3 个 HTTP 路由
├── client.js             面板（左侧栏 + 主面板）
├── lib/
│   ├── dbddl.js          SQL DDL 解析（MySQL/PG/SQLite 三方言）+ 渲染
│   ├── dbimport.js       数据库建图（枢纽表+星形分组）
│   ├── dbconnect.js      直连拉取 + SQLite 文件直读 + 行数估算 + 抽样
│   ├── dbindex.js        索引与慢查询线索（静态推断）
│   ├── relation.js       关联图：双向索引、路径查找、命名约定推断
│   ├── terms.js          中英术语桥接（建库与查询共用同一份词表）
│   ├── route.js          路由引擎（标签匹配 + 关联扩展 + JOIN 链路）
│   ├── expand.js         查询扩展（同义词/疑问词剥离）
│   ├── store.js          SQLite FTS5 存储（含 relations 表）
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
│   ├── tree.js           门面：建库/查询/状态/分析
│   └── host.js           宿主包解析兼容层
├── documents/            工程文档（见第七节）
├── samples/sql/          DDL 测试样例（MySQL/PG/多 schema/无外键/SQLite）
├── samples/必读文档      三档文件库演示
├── scripts/              测试与工具脚本（11 个测试）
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

### 7. 关联不能靠检索文本猜（本轮最大改动）

**踩坑**：早期的"关联扩展"是在命中内容里用正则抓 `→ xxx`，再去全库搜回来。两个致命缺陷：

- **FTS 是单向的**。`order_items` 的文本里有 `order_id → orders`，但 `orders` 的文本里
  永远不会出现 `order_items`。所以"谁指向我"这一半永远补不上——**而那正是明细表的位置**。
- 靠文本里的箭头符号判断结构关系，等于把结构信息降级成文本再猜一遍。

**后果**：问「订单和订单明细怎么关联」，补进来的是 `payments`（它也指向 orders），
`order_items` 反而丢了。**AI 拿着这个结果会编出不存在的关联。**

**解法**：建图时把外键算成一张 `relations` 表落库，两个方向都是 O(1) 查表：

```js
store.relationsFrom('order_items')  // 我指向谁
store.relationsTo('orders')         // 谁指向我  ← 之前完全缺失的这一半
```

同时：
- `describeTable` 把**反向关联写进索引文本**（`被引用：` 段），否则在 orders 里永远搜不到「明细」
- `route.js` 的 `describeLinks` 用 BFS 算出命中表之间的最短路径，直接给「可照抄的 JOIN 链路」
- 路径里有环（`A → B → A → C`）的直接丢弃，对写 JOIN 没指导意义

### 8. 没有外键的库才是常态

真实项目里大量表**根本没有外键约束**（小团队、老系统、ORM 生成的库）。
只看外键，地图就退化成"表清单"，价值掉一半。

**解法**：按 `<表名>_id` 命名约定推断，但必须保守：

- 只认确定性写法（`user` → `users` / `user` / `t_user` / `user_info`），**不做编辑距离模糊匹配**——猜错比不猜更糟
- 带前缀的表名回退一层再试：`sales_order_items.order_id` → `orders`
  （这里踩过：剥掉前缀后要**重新走一遍复数化**，不能直接拿 `order` 去比对）
- 排除操作人字段（`created_by` / `updated_by` / `owner_id` …），它们指向用户表但不是业务关联
- 自引用（`parent_id`）不推断，会在地图里画出环
- **推断出来的边一律标注**，在索引文本里写「（按字段名推断）」，让 AI 知道可信度不同

### 9. 中文说法必须写进索引文本，不能只写标签

**踩坑**：SQLite 库没有 `COMMENT`，中文全落在字段名上。一开始只把中文说法写进
`capability` / `triggerHint`（节点标签），结果：

> 路由选对了分区 → 进到叶子里检索 → **一条都捞不到** → 返回空结果

因为**标签只参与"选哪个分区"，召回靠的是索引文本**。

**解法**：`lib/terms.js` 提供统一词表，两个地方都用：
1. 建标签（`dbimport`）
2. **写进索引文本**（`dbddl.describeTable` / `describeView` 的「中文说法：」行）

这一条有专门的回归测试 `scripts/test-terms.mjs`，测的就是"中文查询能不能召回英文表"。

### 10. `-0` 会让宿主的无损校验失败

**踩坑**：`trkb_query` 在真实环境报 `value is not lossless JSON`，本地测试全绿。

病因：bm25 返回的是**负数**（-0.0000016），`toFixed(4)` 得到 `"-0.0000"`，
`Number()` 回来就是 **`-0`**。JSON 序列化把它写成 `0`，**负零的符号在往返中丢失**，
宿主判定有损，整个结果被拒。

修复：`safeScore()` 里用 `+ 0` 把 `-0` 归一成 `0`。
回归测试见 `scripts/test-output.mjs` 第四节。

**教训**：只测"有命中"的正常路径，永远发现不了分支字段缺失和极值问题。
`test-output.mjs` 现在把**所有返回分支**都过一遍，检查字段集合一致 + 无损序列化。

---

## 六、还有哪些没做

按"运行轻、能力丰富"的原则排优先级：

| 项 | 说明 | 优先级 |
|---|---|---|
| ~~表内容抽样预览~~ | 已完成：`trkb_db_sample` | ✅ |
| ~~SQLite 支持~~ | 已完成：DDL + `.db` 文件直读 | ✅ |
| ~~索引与慢查询线索~~ | 已完成：`trkb_db_analyze` | ✅ |
| ~~隐式关联推断~~ | 已完成：命名约定 | ✅ |
| **ER 图可视化** | 现在是文本树，可以画带连线的图 | 中 |
| 增量更新 | 目前全量重建 | 低 |
| MCP 适配器 | 第二出口 | 低 |
| 文件库的对照实验 | 需要真实语料（用户要整理，体量小） | 低 |

### 明确不做 / 明确限制的（写进插件介绍）

- 执行用户 SQL、DDL 变更、实时同步表结构
- 多用户权限、云同步
- **读数据行**（唯一例外是 `trkb_db_sample`：用户显式要求、只读 3 行、不落盘、不进索引）
- 索引分析**不执行 EXPLAIN**，结论是静态推断的方向，不是测出来的慢查询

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
# --- 原有 ---
node scripts/test-ddl.mjs             # DDL 解析（MySQL + PG）
node scripts/test-dbmap.mjs           # 建图 + 路由
node scripts/test-db-e2e.mjs          # 端到端：建库 → 查询
node scripts/test-full.mjs            # 完整 schema（视图 + 存储过程 + 表规模）
node scripts/test-multi-schema.mjs    # 多 schema

# --- 本轮新增 ---
node scripts/test-relations.mjs       # 反向关联、隐式推断、路径查找
node scripts/test-dbindex.mjs         # 索引分析（重点：最左前缀规则）
node scripts/test-sqlite.mjs          # SQLite（用真实 .db 导出的 DDL 测）
node scripts/test-sample.mjs          # 抽样安全边界（注入面）
node scripts/test-terms.mjs           # 中英桥接（重点：中文能召回英文表）
node scripts/test-output.mjs          # 输出契约（字段一致性 / -0 / 老库兼容）
```

全部 11 个脚本应当 0 失败。新增测试都带断言和 `✗` 输出，退出码非 0 表示有失败。

**两类脚本要分清**：

| 脚本 | 性质 |
|---|---|
| `test-relations` / `test-dbindex` / `test-sqlite` / `test-sample` / `test-terms` / `test-output` | **带断言的回归测试**（共 128 条断言），能自动发现回归 |
| `test-ddl` / `test-dbmap` / `test-db-e2e` / `test-full` / `test-multi-schema` | 早期写的**演示脚本**，只打印结果、不断言，需要人眼看 |

后 5 个留着是因为输出本身有参考价值（能直观看到地图长什么样），
但**它们绿灯不代表没回归**。要判断有没有回归，看前 6 个的断言数。

**注意**：涉及写 `~/.trkb` 的脚本需要提权运行（工作区外）。
测试脚本都用 `TRKB_HOME` 指到 `samples/sql/.trkb-xxx`（已被 gitignore）。

**验证插件是否真的加载了新代码**：光看 `plugin_manager` 返回 `changed: true` 不够，
必须**用真实工具调用**跑一次——本轮就是靠真实调用才发现 `-0` 那个 bug 的。

---

## 九、下一步建议

**最该先做的**：拿用户真实的 MySQL 库试一次。

用户后面要自己搭服务器，肯定有真实 schema。真实数据的表名、注释风格、
关联复杂度都和测试样例不同，能暴露的问题最有价值。
尤其要试**没有外键约束**的库——那是隐式推断的主战场。

**第二优先**：ER 图可视化。文本树已经能用了，但图形化对推广更有说服力。
`relations` 表已经是现成的图数据，画图只是渲染问题。

**第三优先**：拿一个几百张表的大库压一下。现在分组、路径查找都是 O(表数²)，
几十张表毫无压力，几百张需要看一眼耗时。

---

## 十、给下一个对话的提醒

1. **不要在 3 MB 小语料上做 token 收益的调优**——样本太小，结论不可信
2. **中文检索已经解决**，不要重新引入分词库
3. **保持零运行时依赖**——这是这个项目的卖点之一
4. **改完代码要重新加载插件**：
   ```
   plugin_manager set_bundle @y9931666/dsh-plugin-treeroute-kb enabled=false
   plugin_manager set_bundle @y9931666/dsh-plugin-treeroute-kb enabled=true
   ```
   （本地开发时如果是以 `@local/...` 别名挂载的，用别名即可）
   然后**一定要用真实工具调用验证一次**，不要只看测试绿灯
5. **用户积分要过期**，如果还有额度就多做功能，不必拘谨
6. **改动要跑对应测试脚本**，不要凭感觉说"应该没问题"
7. **中英词表只有一份**，在 `lib/terms.js`。不要再在别处写第二份——
   之前 `dbimport.js`、`route.js`、视图逻辑里各有一份硬编码同义词，三份规则已经开始漂移
8. **改完记得重建库再看效果**：索引文本是建库时写死的，
   老库不会自动获得新字段。`trkb_db_analyze` 对老库会明确提示重建
