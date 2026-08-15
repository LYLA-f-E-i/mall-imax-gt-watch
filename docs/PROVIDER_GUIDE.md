# Provider 准入与实现指南

## 可接受来源

新 Provider 必须属于以下一种：

1. 有清晰公开文档、允许此用途的官方匿名 API；
2. 项目或部署者已取得书面授权的合作方 feed；
3. 管理员本地生成的标准化文件；
4. 获授权上游向本服务推送的标准化快照。

网页“无需登录即可看见”不等于允许自动抓取。PR 必须附来源条款 URL、授权证据的可公开摘要、联系渠道、审核日期、最小间隔、每日预算和脱敏 fixture。

## 标准快照

参考 [examples/authorized-feed.example.json](../examples/authorized-feed.example.json)。顶层：

- `schemaVersion`：固定 `1`；
- `source.id/name/kind`：稳定来源标识；push 模式的 `kind` 只接受 `official-api | licensed-feed | manual`。`source.id + venue.id` 会与状态文件绑定，变更时失败关闭，不能由输入自动重建基线；
- `venue.id/name/timezone`：本项目默认 `Asia/Shanghai`；
- `generatedAt`：ISO 8601；
- `showtimes`：最多 500 条。

每个场次：

- `id`：来源内稳定 ID，系统自动加 source namespace；
- `movieTitle`、`startsAt`、`auditorium`、`format`；
- `availability`：允许的状态枚举；
- `quantityBand`：只允许 `unknown | 1-5 | 6-20 | 20+`；
- `purchaseUrl`：可选、HTTPS、域名必须在 `PURCHASE_HOSTS`；
- `observedAt`：来源实际观测时间。

顶层、来源、场馆和场次对象都采用严格字段白名单；未知或拼错字段会失败关闭。座位图、座位号和 hold token 是故意不受支持的数据类型，合作方必须在上游聚合为 `quantityBand`，不能把原始座位图交给 FairSeat 转换。

## HTTP feed 行为

适配器不能获得全局 `fetch` 能力。现有 `safeGetJson` 实现固定 GET、主机白名单、公开 DNS 地址、无重定向、无 Cookie/Authorization、内容类型/大小/超时限制和真实 User-Agent。

默认策略：

- 单源并发：1；
- 真实 HTTP 源最小间隔：60 秒；
- 默认每日预算：720；
- `429`：优先使用 `Retry-After`；
- 其他瞬时失败：指数退避并加入 20% 抖动；
- `401/403`、重定向或内容策略变化：熔断暂停。

如来源条款要求更慢频率，取更保守值。配置只能调慢，不能突破源码下限。

## Push 接入

使用至少 24 字符随机 `INGEST_TOKEN`，并通过 HTTPS 反向代理暴露：

```bash
curl -X POST https://your-host.example/api/ingest \
  -H "Authorization: Bearer $INGEST_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @snapshot.json
```

不要把 token 放入 URL、仓库、日志或浏览器端代码。

默认接收策略为每令牌最短 5 秒、每日 5,760 次；同一场次同类事件 60 秒内只通知一次。可通过 `INGEST_MIN_INTERVAL_SECONDS`、`DAILY_INGEST_BUDGET` 和 `EVENT_COOLDOWN_SECONDS` 调得更保守。超限返回 `429` 与 `Retry-After`；schema、来源身份或来源类型策略失败会持久暂停接入，后续返回 `423`，直到管理员完成复核并显式恢复。

## Provider PR 检查清单

- [ ] 官方公开文档或书面授权摘要；
- [ ] 条款/开发者协议 URL 与审核日期；
- [ ] 只读、场次级、无座位/hold 数据；
- [ ] 固定域名白名单和最小间隔；
- [ ] 脱敏 fixture，不含 Cookie、账号、签名密钥；
- [ ] 离线契约测试，CI 不访问真实平台；
- [ ] `401/403/429`、非 JSON、结构漂移、超时测试；
- [ ] 停用和授权撤销路径；
- [ ] 维护者联系方式。
