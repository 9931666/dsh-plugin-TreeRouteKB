-- 没有外键约束的"野生"库：年轻时没人建约束，字段名就是唯一线索。
-- 用这张表验证命名约定推断：<表名>_id → 复数表，且不能把操作人字段算成业务关联。

CREATE TABLE `users` (
  `id` BIGINT NOT NULL AUTO_INCREMENT COMMENT '用户',
  `phone` VARCHAR(20) NOT NULL COMMENT '手机号',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='用户';

CREATE TABLE `products` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(200) NOT NULL COMMENT '商品名',
  `price` DECIMAL(10,2) NOT NULL COMMENT '售价',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='商品';

CREATE TABLE `categories` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(50) NOT NULL COMMENT '分类名',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='分类';

CREATE TABLE `coupons` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(32) NOT NULL,
  `discount` DECIMAL(8,2) NOT NULL COMMENT '优惠金额',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='优惠券';

-- 主表：id 为主键，没有任何 FOREIGN KEY
CREATE TABLE `orders` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT NOT NULL COMMENT '下单用户',
  `coupon_id` INT DEFAULT NULL COMMENT '使用的优惠券',
  `created_by` BIGINT DEFAULT NULL COMMENT '创建人（操作人，不算业务关联）',
  `amount` DECIMAL(10,2) NOT NULL COMMENT '金额',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='订单';

CREATE TABLE `order_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `order_id` BIGINT NOT NULL COMMENT '所属订单',
  `product_id` BIGINT NOT NULL COMMENT '商品',
  `qty` INT NOT NULL COMMENT '数量',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='订单明细';

CREATE TABLE `product_categories` (
  `product_id` BIGINT NOT NULL,
  `category_id` INT NOT NULL,
  `created_by` BIGINT DEFAULT NULL,
  PRIMARY KEY (`product_id`, `category_id`)
) ENGINE=InnoDB COMMENT='商品分类关联表';

-- 带模块前缀的订单表：验证 <模块>_<实体> 的命名也能连上 orders
CREATE TABLE `sales_orders` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT NOT NULL COMMENT '下单用户',
  `amount` DECIMAL(10,2) NOT NULL COMMENT '金额',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='销售订单（带前缀）';

CREATE TABLE `audit_logs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT DEFAULT NULL,
  `action` VARCHAR(50) NOT NULL COMMENT '操作',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='审计日志';
