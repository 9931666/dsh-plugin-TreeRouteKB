# 目录结构说明

> 一句话：**根目录只放发布物，开发相关的一切都在 `dev/` 下。**
>
> 这样打包、上传、强制覆盖时，永远不会把测试脚本或参考源码混进去。

---

## 一、发布物（会进 npm 包）

这些是用户装插件时真正需要的东西。`package.json` 的 `files` 字段就是按这个列的。

```
TreeRouteKB/
├── index.js              Host 入口：7 个工具 + 5 条 HTTP 路由
├── client.js             面板（左侧栏入口 + 主面板）
├── lib/                  全部源码（22 个文件）
├── locale/               zh.json / en.json（市场展示用）
├── docs/                 插件市场详情页
│   ├── DETAIL.md         规范要求：只有一行图片
│   ├── preview.png       详情页功能图
│   └── screenshot-tree.png   README 里用的第二张图
├── icon.svg              侧边栏与市场的图标
├── cordis.patch.yml      插件挂载声明
├── package.json
├── README.md / README.en.md
└── LICENSE
```

**改动发布物 = 需要发新版本。**

## 二、开发物（不进 npm 包）

```
dev/
├── scripts/              测试与工具脚本（15 个）
├── samples/              测试样例
│   ├── sql/              DDL 样例：MySQL / PG / 多 schema / 无外键 / SQLite
│   ├── small|middle|large/  文件资料库样例
│   └── build-demos.mjs
├── documents/            内部工程文档
│   ├── HANDOFF.md        交接文档（下一个对话必读）
│   ├── POSITIONING.md    产品定位与论证
│   ├── ARTICLE-JUEJIN.md 掘金长文
│   ├── VIDEO-SCRIPT.md   视频配音稿
│   ├── PUBLISH.md        发布检查清单
│   ├── DEFERRED.md       暂缓功能决策存档
│   └── archive/          旧版本归档（v0.1 docx）
└── demo-libraries/       面板演示用的三个小资料库
```

**改这里不需要发新版本**，但改了要跑 `dev/scripts/test-*.mjs`。

## 三、第三方参考（不进包、不进 git）

```
cankao/                   361 个文件 / 3 MB，已写进 .gitignore
```

这些是设计时参考的开源项目源码。**不要提交**，也不要打进包。

## 四、运行时数据（不进包、不进 git）

```
.trkb/                    索引文件（实际位置 ~/.trkb/，可用 TRKB_HOME 改）
dev/samples/sql/.trkb-*/  测试脚本产生的临时索引
*.db / *.db-wal / *.db-shm
*.tgz                     npm 打包产物
```

---

## 五、几条规则

### 跑测试

```bash
# 从仓库根目录跑
node dev/scripts/test-relations.mjs
node dev/scripts/test-dbindex.mjs
node dev/scripts/test-sqlite.mjs
node dev/scripts/test-sample.mjs
node dev/scripts/test-terms.mjs
node dev/scripts/test-output.mjs
node dev/scripts/test-views.mjs
node dev/scripts/test-routes.mjs      # 需要 DSH 正在运行
```

注意脚本在 `dev/scripts/` 下，所以引入了 `../../lib/` 这种两层相对路径。
**别把它们挪回根目录**，否则路径全都要改。

### 加图片

放到 `docs/` 下，然后在 md 里用相对路径引用：

```markdown
![说明](docs/xxx.png)
```

- **插件市场详情页（`docs/DETAIL.md`）只能有一张图**，多了不符合 DSH 规范
- README 可以有任意多张
- 支持的格式：PNG / JPEG / GIF / WebP / AVIF / SVG
- 单张建议 ≤1 MiB（DSH 上限 5 MiB）

### 检查打包内容

```bash
npm.cmd pack --dry-run
```

期望：**33~35 个文件、100KB 左右**。
如果看到 `dev/`、`cankao/`、`*.db` 出现在清单里，说明 `files` 或 `.gitignore` 写错了。

### 强制覆盖上传时

因为根目录只有发布物，直接**整个目录覆盖**是安全的——
`dev/`、`cankao/`、`.trkb` 都不会被打包带上。

但覆盖前值得确认一次：`npm.cmd pack --dry-run` 的清单里没有意料之外的东西。