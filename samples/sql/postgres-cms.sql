-- 内容管理示例（PostgreSQL 方言）
-- 用于验证 TreeRouteKB 对 PG 的 DDL 解析

CREATE TABLE authors (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  bio TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE authors IS '作者信息，含简介';

CREATE TABLE articles (
  id BIGSERIAL PRIMARY KEY,
  author_id BIGINT NOT NULL REFERENCES authors(id),
  title VARCHAR(300) NOT NULL,
  slug VARCHAR(300) NOT NULL UNIQUE,
  content TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  published_at TIMESTAMPTZ,
  CONSTRAINT fk_article_author FOREIGN KEY (author_id) REFERENCES authors(id)
);

COMMENT ON TABLE articles IS '文章正文与发布状态';

CREATE TABLE tags (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) NOT NULL UNIQUE
);

COMMENT ON TABLE tags IS '标签';

CREATE TABLE article_tags (
  article_id BIGINT NOT NULL REFERENCES articles(id),
  tag_id INT NOT NULL REFERENCES tags(id),
  PRIMARY KEY (article_id, tag_id)
);

CREATE TABLE comments (
  id BIGSERIAL PRIMARY KEY,
  article_id BIGINT NOT NULL REFERENCES articles(id),
  author_name VARCHAR(100) NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE comments IS '文章评论';
