-- 带视图与存储过程的完整示例（MySQL + PG 混合特性）
-- 用于验证 TreeRouteKB 对完整 schema 的覆盖

CREATE TABLE `customers` (
  `id` INT NOT NULL AUTO_INCREMENT COMMENT '客户ID',
  `name` VARCHAR(100) NOT NULL COMMENT '客户名称',
  `level` TINYINT NOT NULL DEFAULT 1 COMMENT '会员等级 1普通 2银卡 3金卡',
  PRIMARY KEY (`id`)
) COMMENT='客户档案';

CREATE TABLE `orders` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `customer_id` INT NOT NULL COMMENT '下单客户',
  `amount` DECIMAL(10,2) NOT NULL COMMENT '订单金额',
  `status` TINYINT NOT NULL DEFAULT 0 COMMENT '0待付 1已完成 2已取消',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_customer` (`customer_id`),
  CONSTRAINT `fk_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`)
) COMMENT='订单';

CREATE TABLE `payments` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `order_id` INT NOT NULL COMMENT '关联订单',
  `method` VARCHAR(20) NOT NULL COMMENT '支付方式',
  `paid_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `fk_pay_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`)
) COMMENT='支付记录';

CREATE VIEW `v_customer_orders` AS
  SELECT c.id AS customer_id, c.name, COUNT(o.id) AS order_count, SUM(o.amount) AS total
  FROM customers c
  LEFT JOIN orders o ON o.customer_id = c.id
  GROUP BY c.id, c.name;

CREATE VIEW `v_paid_orders` AS
  SELECT o.id, o.amount, p.method
  FROM orders o
  JOIN payments p ON p.order_id = o.id
  WHERE p.paid_at IS NOT NULL;

CREATE PROCEDURE `sp_close_orders`(IN p_days INT)
BEGIN
  UPDATE orders SET status = 1 WHERE created_at < NOW();
END;

CREATE FUNCTION `fn_customer_total`(p_id INT) RETURNS DECIMAL(10,2)
BEGIN
  RETURN 0;
END;
