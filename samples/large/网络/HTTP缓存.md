# HTTP 缓存机制

## 强缓存

浏览器直接使用本地副本，不发请求。

`Cache-Control: max-age=3600` 表示资源在 3600 秒内可以直接使用。
`Cache-Control: no-cache` 表示可以缓存，但每次使用前必须向服务端确认。
`Cache-Control: no-store` 表示完全不能缓存，适用于敏感数据。

`Expires` 是 HTTP/1.0 的字段，用绝对时间表示，受客户端时钟影响，已被 Cache-Control 取代。

## 协商缓存

浏览器带上标识询问服务端，资源没变则返回 304，不传输内容。

`ETag` / `If-None-Match`：基于资源内容的哈希，精度高。
`Last-Modified` / `If-Modified-Since`：基于修改时间，精度只有秒级。
ETag 优先级高于 Last-Modified。

## 实际策略

HTML 入口文件用 `no-cache`，保证用户总能拿到最新的资源引用。
JS、CSS 等静态资源带内容哈希的文件名，配置长缓存 `max-age=31536000, immutable`。
资源更新时文件名变化，浏览器自然会请求新文件。

这样既保证了更新及时，又最大化利用了缓存。
