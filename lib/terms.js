/**
 * 英文标识符 → 中文概念 的桥接表。
 *
 * 为什么必须单独成文件：
 *   数据库里的表名字段名几乎全是英文（orders / product_id），
 *   而用户提问几乎全是中文（订单、商品）。这两边没有共同 token，
 *   FTS 一条都命中不了。
 *
 * 这张表在两个地方都要用：
 *   1. 建标签（dbimport）：让路由层能按中文命中分区与叶子
 *   2. 写索引文本（dbddl.describeTable）：让叶子召回能按中文命中内容
 *
 * 第 2 点是最容易漏的——只写进标签的话，路由能选对分区，
 * 进到叶子里却什么都捞不到，最后返回空结果。
 */

/**
 * 词表：[匹配表名/字段名的正则, 中文说法[]]
 *
 * 匹配对象是**单个标识符**（orders、product_id、v_daily_sales），
 * 所以正则要做完整词边界匹配，不能匹配到别的词的子串
 *（否则 `user_roles` 会因为含 `user` 而被当成「用户表」）。
 */
export const EN_CN_TERMS = [
  // ---- 电商 / 交易 ----
  [/(^|_)orders?(_|$)|order_id/i, ['订单']],
  [/(^|_)order_?items?(_|$)|order_lines?/i, ['订单明细', '明细']],
  [/(^|_)carts?(_|$)/i, ['购物车']],
  [/(^|_)products?(_|$)|product_id/i, ['商品', '产品']],
  [/(^|_)skus?(_|$)/i, ['SKU', '规格']],
  [/(^|_)prices?(_|$)/i, ['价格', '售价']],
  [/(^|_)categor(y|ies)(_|$)|category_id/i, ['分类', '类目']],
  [/(^|_)brands?(_|$)/i, ['品牌']],
  [/(^|_)inventory(_|$)|stock/i, ['库存', '存货']],
  [/(^|_)warehouses?(_|$)/i, ['仓库']],
  [/(^|_)payments?(_|$)|payment_id/i, ['支付', '付款']],
  [/(^|_)refunds?(_|$)/i, ['退款', '退货']],
  [/(^|_)invoices?(_|$)/i, ['发票']],
  [/(^|_)coupons?(_|$)/i, ['优惠券', '优惠']],
  [/(^|_)discounts?(_|$)/i, ['折扣']],
  [/(^|_)shipments?|shipping|delivery/i, ['发货', '物流', '配送']],
  [/(^|_)address(es)?(_|$)/i, ['地址']],

  // ---- 人 ----
  [/(^|_)users?(_|$)|user_id/i, ['用户', '账号']],
  [/(^|_)customers?(_|$)|customer_id/i, ['客户', '顾客']],
  [/(^|_)members?(_|$)/i, ['会员']],
  [/(^|_)employees?(_|$)|staff/i, ['员工']],
  [/(^|_)departments?(_|$)/i, ['部门']],
  [/(^|_)roles?(_|$)|role_id/i, ['角色']],
  [/(^|_)permissions?(_|$)/i, ['权限']],
  [/(^|_)accounts?(_|$)/i, ['账户']],

  // ---- 内容 ----
  [/(^|_)articles?(_|$)|posts?/i, ['文章', '帖子']],
  [/(^|_)comments?(_|$)/i, ['评论']],
  [/(^|_)tags?(_|$)|tag_id/i, ['标签']],
  [/(^|_)attachments?(_|$)/i, ['附件']],
  [/(^|_)files?(_|$)|documents?/i, ['文件', '文档']],
  [/(^|_)medias?(_|$)|images?/i, ['媒体', '图片']],

  // ---- 日志 / 审计 ----
  [/(^|_)logs?(_|$)/i, ['日志']],
  [/(^|_)audits?(_|$)/i, ['审计']],
  [/(^|_)histories|history/i, ['历史', '记录']],
  [/(^|_)sessions?(_|$)/i, ['会话']],
  [/(^|_)tokens?(_|$)/i, ['令牌']],

  // ---- 常见字段语义 ----
  [/(^|_)amount|(^|_)total|price(_|$)/i, ['金额', '总额']],
  [/(^|_)quantity|qty(_|$)/i, ['数量']],
  [/(^|_)status(_|$)/i, ['状态']],
  [/(^|_)level(_|$)/i, ['等级']],
  [/(^|_)created_?at|created(_|$)/i, ['创建时间']],
  [/(^|_)updated_?at(_|$)/i, ['更新时间']],
  [/(^|_)deleted(_|$)/i, ['删除标记']],

  // ---- 统计口径（视图名常见）----
  [/(^|_)sales?(_|$)|revenue/i, ['销售', '营收']],
  [/(^|_)daily|every_?day/i, ['每天', '每日', '按天']],
  [/(^|_)monthly|per_?month/i, ['每月', '月度', '按月']],
  [/(^|_)yearly|annual/i, ['每年', '年度', '按年']],
  [/(^|_)summary|report|stats?(_|$)/i, ['汇总', '报表', '统计']],
  [/(^|_)count|num(_|$)/i, ['计数', '数量']],
  [/(^|_)avg|average/i, ['平均']],
  [/(^|_)sum(_|$)|(^|_)total(_|$)/i, ['合计', '总计', '求和']],
]

/**
 * 从一个标识符里推出中文说法。
 *
 * 标识符会先拆词（v_daily_sales → daily, sales），再逐词查表，
 * 这样带前缀的命名（t_orders、v_order_list）也能命中。
 *
 * @param {string} identifier 表名或字段名
 * @returns {string[]} 去重后的中文说法
 */
export function zhAliasesOf(identifier) {
  const raw = String(identifier ?? '').trim()
  if (!raw) return []

  const out = new Set()
  const pieces = [raw, ...raw.split(/[_\-./]+/).filter(Boolean)]

  for (const piece of pieces) {
    for (const [re, zh] of EN_CN_TERMS) {
      // 正则自带边界，但 piece 是短词时容易误伤，这里再做一次长度保护
      if (piece.length < 2) continue
      if (re.test(piece)) for (const w of zh) out.add(w)
    }
  }
  return [...out]
}

/**
 * 为一张表推出它的中文说法清单（表名 + 字段名一起推）。
 *
 * 字段名很关键：一张没有注释的 `t_01` 表，如果它的字段是
 * `order_no / amount / pay_time`，那它其实一眼就能认出是订单表。
 *
 * @param {{ name: string, columns?: Array<{ name: string }> }} table
 * @param {number} [limit]
 * @returns {string[]}
 */
export function zhAliasesOfTable(table, limit = 12) {
  const out = []
  const seen = new Set()
  const push = (list) => {
    for (const w of list) {
      if (seen.has(w)) continue
      seen.add(w)
      out.push(w)
    }
  }

  push(zhAliasesOf(table.name))
  for (const col of table.columns ?? []) {
    // 字段名只取"带 _id / 明确业务词"的，避免 id/name 这类通用词污染标签
    if (/^id$|^(name|created_at|updated_at|deleted_at|sort|remark)$/i.test(col.name)) continue
    push(zhAliasesOf(col.name))
  }
  return out.slice(0, limit)
}
