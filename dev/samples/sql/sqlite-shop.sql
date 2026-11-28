-- SQLite 示例：一个小商店。
--
-- 用来验证 TreeRouteKB 对 SQLite 的支持。
-- 造库方式（任意一种）：
--   1. sqlite3 shop.db < samples/sql/sqlite-shop.sql
--   2. 用 node:sqlite 执行本文件的语句
-- 然后把 .db 文件路径传给 trkb_db_import 的 file_path，
-- 或者用 sqlite3 shop.db .schema 导出后贴进 sql_text。
--
-- 特征：
--   · 没有内联 COMMENT（SQLite 不支持），靠字段名与命名约定
--   · 外键是列级 REFERENCES 写法
--   · 索引单独 CREATE INDEX
--   · 有 AUTOINCREMENT、括号默认值

CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  level INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'pending',
  total REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL
);

CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_items_order ON order_items(order_id);
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_customers_level ON customers(level);

CREATE VIEW v_order_totals AS
  SELECT o.id AS order_id, c.name AS customer, SUM(i.qty * i.unit_price) AS total
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
  JOIN order_items i ON i.order_id = o.id
  GROUP BY o.id, c.name;
