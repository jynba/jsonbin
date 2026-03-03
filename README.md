### jsonbin

一个部署在 Cloudflare Workers 上的轻量“JSON KV”服务：

- 以 `namespace` 作为顶层 KV key，把整份 JSON 存在 Cloudflare KV 里
- 通过 URL path 访问/写入 JSON 的子路径（`a/b/c` => JSONPath `a.b.c`）
- 支持只读/读写授权（含管理员 master key）

---

### 部署

#### 1) 前置条件

- Node.js（建议 LTS）
- `pnpm`
- Cloudflare 账号 + 可用的 Workers
- 安装并登录 `wrangler`

#### 2) 安装依赖

```bash
pnpm install
```

#### 3) 创建 Cloudflare KV（生产/预览）并绑定

本项目通过 `wrangler.toml` 的 `kv_namespaces` 绑定一个 KV namespace：

```toml
kv_namespaces = [
  { binding = "JSONBIN", id = "...", preview_id = "..." }
]
```

如果你要在自己的账号下部署，请自行创建 KV 并把 `id`/`preview_id` 写回 `wrangler.toml`。

示例命令（以 wrangler 实际输出为准）：

```bash
wrangler kv namespace create JSONBIN
wrangler kv namespace create JSONBIN --preview
wrangler kv namespace list
```

把输出中的 id 填到 `wrangler.toml`：

- `id`：生产环境 KV id
- `preview_id`：`wrangler dev` 预览环境 KV id

#### 4) 配置环境变量 / 密钥

服务使用以下配置：

- `APIKEY`（必配，建议）：管理员 master key，用于签发 token、以及管理员访问
- `DEFAULT_AUTHORIZATION`（可选）：默认授权（当请求方不是 admin 时生效）

`APIKEY` 请使用 secret 方式写入（不会出现在配置文件里）：

```bash
wrangler secret put APIKEY
```

`DEFAULT_AUTHORIZATION` 可写在 `wrangler.toml` 的 `[vars]` 中（项目已给出示例）。

`DEFAULT_AUTHORIZATION` 的格式是“querystring 风格”的键值对：

- key：授权条目（见“授权模型”）
- value：`r` 或 `rw`（空字符串等同 `r`）

例如：

```toml
[vars]
DEFAULT_AUTHORIZATION = "public::*=r&demo=rw"
```

#### 5) 本地开发

```bash
pnpm dev
```

默认会启动 `wrangler dev src/index.ts`。

#### 6) 部署到 Cloudflare

```bash
pnpm deploy
```

等同：`wrangler deploy --minify src/index.ts`。

---

### 授权方式

#### 1) 令牌的来源（user token）

每个请求都会尝试从以下位置读取 `userToken`（优先级从高到低）：

1. URL query：`?key=...`
2. Header：`Authorization: Bearer ...`
3. Cookie：`key=...`

对应实现见 `src/auth.ts#getUserToken()`。

#### 2) 管理员（admin / master key）

满足任一条件将视为 `admin`：

- 环境变量 `APIKEY` 为空（不建议这样部署）
- `userToken === APIKEY`

管理员拥有所有路径的读写权限，并且可以调用管理接口：`/_/token`、`/_/list`。

#### 3) 默认授权（DEFAULT_AUTHORIZATION）

当请求方不是 `admin` 时，会读取 `DEFAULT_AUTHORIZATION` 作为“基础权限”。如果没有配置则默认无权限。

格式示例：

- `demo=rw`：整个 `demo` namespace 可读写
- `demo::a.b.c=rw`：只允许访问 `demo` 下的 JSON 子路径 `a.b.c`（以及它的子字段）

注意：代码用 `URLSearchParams` 解析，因此 `DEFAULT_AUTHORIZATION` 本质上是 `k=v&k2=v2` 这样的字符串。

#### 4) JWT Token（细粒度授权）

你可以用管理员权限调用 `/_/token` 签发一个带权限的 JWT，然后把它作为 `userToken` 使用。

服务会用 `APIKEY` 作为 JWT 签名/验签密钥（见 `src/auth.ts#jwtSign` / `jwtVerify`）。

JWT payload 中的 `a` 字段为授权表（`Record<string,'r'|'rw'>`），服务会把它与 `DEFAULT_AUTHORIZATION` 合并：

- 同一条目只要任一方是 `rw`，合并后就是 `rw`
- 未通过验签或格式不符合要求的 token 视为无效（401）

#### 5) 授权条目（key）的匹配规则

授权检查发生在 `namespace + '/' + jsonpath` 上，其中：

- `namespace`：URL 的第一段 path（例如 `/demo/a/b` 的 `demo`）
- `jsonpath`：剩余 path 用 `.` 连接（例如 `/demo/a/b` 的 jsonpath 是 `a.b`）

条目 key 的规则：

- 如果 key 不包含 `/`：视为 namespace（例如 `demo`）
  - 会自动扩展成 `demo/` 与 `demo/*`
- 如果 key 包含 `/`：视为 `namespace/jsonpath`（例如 `demo/a.b`）
  - 如果 key 不以 `*` 结尾，会额外允许其子路径（追加 `.*`）

匹配采用 glob 风格语法（支持 \* 等通配符）。
示例：

`demo/*`
`demo/a.*`
`demo/**`
用于实现不同层级的路径匹配。

---

### API 一览

路由在 `src/index.ts`：

- 公共：`GET /`
- 管理：`GET /_/signin`、`GET /_/token`、`GET /_/list`、`GET /_/list/:prefix`
- KV 数据：`GET|POST|PATCH|DELETE /*`（注意：当前 `DELETE` 实际会返回 405，见下文）

所有响应默认 `Content-Type: application/json; charset=utf-8`，并启用 CORS（`src/index.ts` 使用 `hono/cors`）。

#### 0) `GET /`

健康检查 + 返回当前请求解析出的授权信息：

```json
{ "ok": true, "authorization": "admin" }
```

当不是管理员时，`authorization` 可能是 `null` 或一张授权表。

#### 1) `GET /_/signin`

把当前请求解析到的 `userToken` 写入 cookie `key`，然后 `302` 重定向到 `/`。

- cookie：`httpOnly`, `secure`, `sameSite=Strict`, `path=/`, `maxAge=180 days`

适合把 `?key=...` 固化为浏览器 cookie。

#### 2) `GET /_/token`（管理员）

签发一个 JWT token（用 `APIKEY` 签名），用于后续携带细粒度权限。

查询参数：

- `ttl`：有效期（秒）
  - 不传：默认 15 分钟
  - `ttl>=0`：`exp = iat + ttl`
  - `ttl<0`：不设置 `exp`（不过期）
- `svc`：可选的 service 名称（原样写入 payload）
- `r`：可重复参数，添加只读授权条目（例如 `&r=demo&r=demo/a.b`）
- `rw`：可重复参数，添加读写授权条目
- `raw=1`：返回纯 token 字符串（`text/plain`）而非 JSON

返回（默认 JSON）：

```json
{
  "id": "...",
  "service": null,
  "createdAt": "2026-01-01T00:00:00.000Z",
  "expiresAt": "2026-01-01T00:15:00.000Z",
  "authorization": { "demo": "rw" },
  "token": "eyJ..."
}
```

如果你没有提供任何 `r`/`rw`，服务会默认给一个示例条目（`test=r`），避免生成空授权表。

#### 3) `GET /_/list` / `GET /_/list/:prefix`（管理员）

列出 KV 中的 keys（即所有 `namespace`）。

- `GET /_/list`：不加前缀过滤
- `GET /_/list/:prefix`：按 prefix 过滤
  - 如果 `:prefix` 以 `*` 结尾，会自动去掉 `*` 再作为 prefix

查询参数：

- `limit`：默认 50；`<=0` 表示不限制
- `cursor`：分页游标

返回：

```json
{
  "keys": ["demo", "public"],
  "next": "..."
}
```

`next` 为 `null` 表示已列完。

---

### KV 数据 API（核心）

核心思路：

- 第 1 段 path 是 `namespace`
- 后续每段 path 是 JSON 的一层 key（内部用 `.` 拼成 `jsonpath` 参与授权检查）

例如：

- `/demo` => namespace `demo`，jsonpath `[]`
- `/demo/a/b` => namespace `demo`，jsonpath `["a","b"]`

#### 1) `GET /:namespace/...`

读取数据（需要 `r` 权限）。

如果读取到的值是字符串，服务会以 `text/plain; charset=utf-8` 返回原始字符串；否则返回 JSON。

支持查询参数（见 `src/kv_query.ts`）：

- `q`：JSONPath 查询（使用 `jsonpath` 库）
- `first=1`：仅取 `q` 查询结果的第一个元素（要求结果是数组）
- `shape`：对输出做“投影/重塑”，值为 JSON 字符串
- `count=1`：对数组或对象计数（数组长度 / 对象 key 数）

示例：

```bash
# 读取 demo 下整个 JSON
curl -H 'Authorization: Bearer <token>' https://<your-domain>/demo

# 读取 demo.a.b
curl -H 'Authorization: Bearer <token>' https://<your-domain>/demo/a/b

# JSONPath 查询 + 计数
curl -H 'Authorization: Bearer <token>' 'https://<your-domain>/demo?q=$.items[*]&count=1'
```

#### 2) `POST /:namespace/...`

写入/覆盖某个子路径的值（需要 `rw` 权限）。

- `Content-Type: application/json`：请求体会解析为 JSON
- `Content-Type: text/plain`：请求体会按纯文本读取并作为字符串写入

示例：

```bash
curl -X POST \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"a":1}' \
  https://<your-domain>/demo
```

#### 3) `PATCH /:namespace/...`

对对象做 JSON Merge Patch，或对数组做 append（需要 `rw` 权限）。

查询参数：

- `append=1`：目标值必须是数组；请求体会作为一个元素 `push` 进去
- `max=N`：仅在 `append=1` 时生效，数组超过 `N` 会截断保留最后 `N` 个
- `create=1`：当目标路径不存在时创建
  - `append=1` 时创建空数组 `[]`
  - 否则创建空对象 `{}`

示例：

```bash
# 对对象做 merge patch
curl -X PATCH \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"enabled":true}' \
  https://<your-domain>/demo/config?create=1

# 对数组 append
curl -X PATCH \
  -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"ts": 123}' \
  'https://<your-domain>/demo/events?append=1&create=1&max=100'
```

#### 4) `DELETE /:namespace/...`

虽然路由层面注册了 `DELETE`（见 `src/index.ts`），但当前 `src/kv.ts` 并未实现 `DELETE` 分支，因此会返回 `405 Method Not Allowed`。

如果你需要“删除某个子路径”，当前可用的替代做法是：

- 通过 `POST` / `PATCH` 把该路径覆盖为 `null`（语义上表示删除）

---

### 错误响应

非 2xx 时返回 JSON（见 `src/error.ts#errorToResponse`）：

```json
{
  "ok": false,
  "error": "unauthorized",
  "message": "Authorization Key is Missing"
}
```

常见状态码：

- `401`：未提供 token 或 token 无效
- `403`：已提供 token，但权限不足
- `404`：路径不存在
- `405`：方法不支持
