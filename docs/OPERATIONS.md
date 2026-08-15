# 运维指南

## 本地单实例

```bash
npm start
```

默认监听 `127.0.0.1:8787`，状态写入 `./data/<mode>-state.json`（例如 `demo-state.json`）。按模式/来源隔离状态文件可避免把旧基线误用于新来源。文件包含场次、事件、非敏感订阅规则和投递状态，不包含账号、Cookie、验证码或支付信息。

## Docker Compose

```bash
ADMIN_TOKEN="$(openssl rand -hex 32)" docker compose up --build -d
docker compose logs -f fairseat
```

PowerShell 可先执行 `$env:ADMIN_TOKEN = [guid]::NewGuid().ToString('N')`。Compose 将端口发布到宿主机回环地址并使用 named volume；仓库不提供固定默认令牌，缺少令牌会失败关闭，已知示例占位符也会被拒绝。

生产部署：

- 使用 HTTPS 反向代理，限制 `/api/ingest` 来源；
- 将 `PUBLIC_BASE_URL` 设置为经过代理后的 HTTPS origin；
- 将 secret 放在平台 secret manager，不放 Compose 文件；
- 限制容器出口，只允许经批准的 feed/webhook 主机；
- 单实例运行 collector；扩容前先迁移数据库和分布式租约；
- 备份状态文件/volume，并定期验证恢复；
- 将 RSS 视为公开信息，不在事件中加入个人数据；
- 监控 `sourceSuspended`、`lastPollOutcome` 和快照新鲜度。

## 健康检查

- `/healthz`：进程可响应；
- `/readyz`：已建立基线、来源未暂停、最近快照未超过 `MAX_SNAPSHOT_AGE_SECONDS`；push 在首份合格快照前返回 `503`；
- `/api/info`：查看有效轮询间隔、请求预算、最近结果和暂停原因。

## 故障处理

### 数据源暂停

不要直接重启绕过；暂停状态会持久化。先核对来源条款、域名、响应 Content-Type、schema、授权状态和对方通知。完成复核后，由管理员显式恢复：

```bash
curl -X POST https://fairseat.example.org/api/source/resume \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

恢复操作不会清除持久化请求下限，因此不能借此提前重试。

### `429`

程序会尊重 `Retry-After` 并退避。应进一步调大 `POLL_INTERVAL_SECONDS` 或降低每日预算，不要增加实例或代理。

### 状态文件损坏

停止服务，保留原文件用于排查，从最近备份恢复。没有备份时可把损坏文件移出 `data/` 后重新启动建立新基线；首次快照不会发送通知。

## 数据保留

MVP 自动限制为最近 500 场次、1,000 事件、2,000 投递记录。删除订阅会立即从主状态移除；已有历史事件只保存匹配订阅 ID，不保存通知目的地址。

事件和投递 outbox 在同一次原子状态更新中创建，待投递项自带不可变事件/订阅摘要，不依赖历史事件保留期。Webhook 使用租约、有限批次后台 worker 和独立重试时钟，语义为 at-least-once；接收方应以 payload 中的 `event.id` 幂等去重。2,000 条 active outbox 满载时系统返回 `503` 并对上游施加背压，不会裁掉 pending/sending 投递。
