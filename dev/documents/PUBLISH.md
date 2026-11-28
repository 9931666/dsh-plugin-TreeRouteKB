# 发布到 npm 的检查清单

> 这份清单来自一次真实的发布事故：测试全绿、CI 配置写着发布成功，
> 但 `latest` 标签停在两个版本前，市场上显示的是两个月前的版本。
>
> **发之前逐条打勾，不要凭记忆。**

---

## 一、发之前

- [ ] `package.json` 的 `version` 确实改了（不是只改了 commit message）
- [ ] `private` 字段已删除（否则 npm 直接拒绝）
- [ ] 包名与 npm 上的 scope 一致：`@y9931666/dsh-plugin-treeroute-kb`
- [ ] `cordis.patch.yml` 里的 `name` 与新包名一致
- [ ] `client.js` 顶部的 `window.__ModuleLoader__.load({ id: ... })` 与新包名一致
- [ ] 本地 `plugin_manager` 挂的是同一个包名（不然装的是新版、跑的是旧版）

## 二、跑一遍测试

```bash
# 带断言的回归测试（这些挂了就不要发）
node scripts/test-relations.mjs
node scripts/test-dbindex.mjs
node scripts/test-sqlite.mjs
node scripts/test-sample.mjs
node scripts/test-terms.mjs
node scripts/test-output.mjs
node scripts/test-routes.mjs     # 需要 DSH 正在运行（会真打 HTTP）

# 演示脚本（看输出是否正常，无断言）
node scripts/test-ddl.mjs
node scripts/test-dbmap.mjs
node scripts/test-db-e2e.mjs
node scripts/test-full.mjs
node scripts/test-multi-schema.mjs
```

全绿之后再继续。当前基线：**7 个脚本 / 143 条断言**。

## 三、检查打包内容

```bash
npm pack --dry-run
```

- [ ] `total files` 数量合理（当前应为 33 个左右）
- [ ] **没有**把 `documents/` 这类内部开发文档打进去
- [ ] 有 `index.js` / `client.js` / `lib/` / `cordis.patch.yml` / `docs/DETAIL.md`
- [ ] 没有任何 `node_modules` 或 `.db` 文件

## 四、发布

```bash
# 正式版
npm publish --access public

# 预发布版（-rc / -beta 后缀）
npm publish --access public --tag next
```

> npm 7+ 起不再按 `-rc.N` 后缀自动推断渠道。**带连字符的版本不写 `--tag` 会把预发布版推上 `latest`**，
> 让 `npm i` 的普通用户装到 rc 版。

## 五、发完必须确认（最容易被忘）

```bash
npm view @y9931666/dsh-plugin-treeroute-kb dist-tags
npm view @y9931666/dsh-plugin-treeroute-kb version
```

- [ ] `dist-tags` 里的 `latest` **就是**刚发的版本
- [ ] 如果不是（因为走了 `--tag next`），补一条：
      ```bash
      npm dist-tag add @y9931666/dsh-plugin-treeroute-kb@0.2.1 latest
      ```

**插件市场是按 `dist-tags.latest` 采集版本的。** 这一步漏了，市场页面就会一直显示旧版本，
而本地 `npm view version` 看起来又是新的——这是最容易自我欺骗的地方。

## 六、装一次验证

```bash
# 在一个新的 profile 里装，避免本地旧代码影响判断
dsh plugin --profile <新profile> add @y9931666/dsh-plugin-treeroute-kb@0.2.1
```

装完**重启 DSH、刷新页面**，然后：

1. 左侧栏有「树途资料库」入口
2. 调用 `trkb_db_check()` 能返回
3. 用 `sqlite-shop.sql` 造一个库，`trkb_db_import({ file_path })` 能建图
4. `trkb_query` 能返回关联路径

**只验证"能装"不够，要验证"装上去能跑"。**

## 七、本地开发与发布的区别

本地开发用 `plugin_manager set_bundle` 挂源码目录，改完重新加载即可。
但**用户装的是 npm 上的 tarball**，两者可能不一致：

- 本地改完没重新加载 → 测的是旧代码
- 忘记改版本号 → 发布物与本地不一致
- `files` 字段写漏 → 某文件没进包，用户装上就崩

发布前用 `npm pack --dry-run` 看清单，是最便宜的一道保险。
