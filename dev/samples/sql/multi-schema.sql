-- 多 schema 示例（PostgreSQL 大型系统的典型结构）

CREATE SCHEMA sales;
CREATE SCHEMA inventory;
CREATE SCHEMA auth;

CREATE TABLE auth.users (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE auth.users IS '用户账户';

CREATE TABLE auth.roles (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) NOT NULL UNIQUE
);
COMMENT ON TABLE auth.roles IS '角色定义';

CREATE TABLE auth.user_roles (
  user_id BIGINT NOT NULL REFERENCES auth.users(id),
  role_id INT NOT NULL REFERENCES auth.roles(id),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE inventory.products (
  id BIGSERIAL PRIMARY KEY,
  sku VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(200) NOT NULL,
  price DECIMAL(10,2) NOT NULL,
  category VARCHAR(50)
);
COMMENT ON TABLE inventory.products IS '商品主数据';

CREATE TABLE inventory.stock (
  product_id BIGINT PRIMARY KEY REFERENCES inventory.products(id),
  quantity INT NOT NULL DEFAULT 0,
  warehouse VARCHAR(50) NOT NULL DEFAULT 'main',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE inventory.stock IS '库存数量';

CREATE TABLE sales.orders (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES auth.users(id),
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  total DECIMAL(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE sales.orders IS '销售订单';

CREATE TABLE sales.order_lines (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES sales.orders(id),
  product_id BIGINT NOT NULL REFERENCES inventory.products(id),
  quantity INT NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL
);
COMMENT ON TABLE sales.order_lines IS '订单明细';

CREATE VIEW sales.v_daily_sales AS
  SELECT DATE_TRUNC('day', o.created_at) AS day, COUNT(*) AS orders, SUM(o.total) AS revenue
  FROM sales.orders o
  GROUP BY 1;
