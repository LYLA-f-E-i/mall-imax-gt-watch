# 架构

## 目标

FairSeat 的核心性质是“共享、只读、变化驱动”。无论有 1 个还是 1,000 个订阅者，每个数据源都只执行同一条采集链路；通知扇出不会触发额外上游查询。

```mermaid
flowchart TD
  S["Demo / File / Authorized HTTPS / Push"] --> P["Provider contract"]
  P --> V["Schema and policy validation"]
  V --> C["Snapshot processor"]
  C --> J["Atomic JSON state"]
  C --> D["Change detector"]
  D --> M["Subscription matcher"]
  M --> O["Delivery outbox"]
  O --> N["Console / RSS / HTTPS webhook"]
  N --> H["Manual handoff to official checkout"]
```

## 组件

### Provider

Provider 只有 `fetchSnapshot()` 读取能力。契约中不存在登录、hold、reserve、book、pay 或 captcha 方法。

- `DemoProvider`：进程内固定场景，零外连。
- `FileProvider`：读取管理员指定的本地标准化 JSON。
- `HttpJsonProvider`：通过受控网络层读取已审核的 HTTPS JSON。
- Push：上游经 Bearer 鉴权调用本地 ingest API，不产生上游轮询。

### 受控网络层

实时 HTTP feed 强制：

- HTTPS 且 URL 不含用户名/密码；
- 主机显式白名单；
- DNS 所有结果不得为私网、环回、链路本地或特殊地址；
- 自定义 DNS lookup 固定到审核后的公开地址，降低 DNS rebinding 风险；
- 只发 GET，不携带 Cookie 或认证头；
- 禁止重定向，限定 8 秒绝对时限、1 MiB、`application/json`；
- 支持 ETag；`401/403`、非 JSON、无效 JSON、重定向触发暂停；
- `429` 尊重 `Retry-After`，其他失败指数退避。

### 快照与事件

首个快照只建立基线。之后每个 namespaced showtime ID 比较状态：

- 新 ID → `showtime_added`
- 未开售/未知/售罄 → 可用 → `sales_opened` 或 `availability_returned`
- 可用数量区间增大 → `availability_increased`
- 可用 → 售罄 → `sold_out`
- 连续两个快照缺失 → `showtime_cancelled`

解析失败永远不会被解释为售罄。事件 ID 根据场次、类型和前后状态计算；持久化层拒绝重复事件。Push 默认按令牌强制最短接收间隔、每日预算，并对同一场次同类事件应用通知冷却，避免错误上游造成写入或通知风暴。

### 存储

MVP 使用单文件 JSON：每次更新在进程内串行化，写入权限为 `0600` 的临时文件后原子 rename。保留最近 500 个场次、1,000 个事件和 2,000 条投递记录。

这是明确的单实例设计。多实例部署必须先迁移到支持唯一约束、事务 Outbox 和分布式租约的数据库；否则多个 collector 可能重复查询数据源。

### 通知

RSS 从缓存事件生成，不访问上游。Webhook 目标只能由管理员环境变量设置，并应用独立域名白名单、SSRF 防护、无重定向、8 秒绝对超时、最多五次指数退避。事件和自包含 outbox payload 同事务写入；投递采用租约、有限批次后台 worker 与独立重试时钟，语义为 at-least-once。active outbox 满载时上游获得显式背压，pending/sending 永不因保留期裁剪。可选 `WEBHOOK_SECRET` 生成 `X-FairSeat-Signature: sha256=...`。

## 不变量

测试和代码审查必须持续保证：

1. 订阅数量不影响上游请求数量。
2. 真实数据源的最小轮询间隔不能被配置降低到 60 秒以下。
3. 外部实时源只能 GET 标准 JSON；无浏览器自动化、Cookie 或登录态。
4. 上游异常不会制造“售罄”或“有票”事件。
5. 座位级数据和 hold token 在 schema 边界被拒绝。
6. 公网绑定必须有管理员令牌。
7. 用户交易始终在官方渠道人工完成。
