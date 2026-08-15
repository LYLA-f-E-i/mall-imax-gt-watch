# FairSeat · 华南MALL IMAX GT 公平购票提醒

一个面向影迷的公益、开源、只读监测项目。它把东莞万达影城华南MALL店 IMAX GT 场次与粗粒度余票变化统一采集、去重并公平广播，再把用户送到官方或正规购票渠道，手动完成登录、验证码、选座、下单与支付。

> 当前状态：`v0.1.0` 可运行 MVP。仓库包含完整离线演示、本地文件导入、获授权 HTTPS JSON feed、获授权推送接入、Web 仪表盘、RSS、Webhook、持久化、限流/退避/熔断和测试。**目前没有声称可用的实时影院适配器**，因为尚未发现可匿名使用的官方实时 feed，也没有获得票务平台的书面接口授权。

## 项目目标

热门 IMAX GT 场次的普通观众常常输在“知道得太晚”。FairSeat 试图把优势放在更快、更公平的信息分发上：

- 一次上游采集服务所有订阅者，订阅人数不会放大影院端请求；
- 只在新增场次、开售、回票、余票增加、售罄或取消时产生幂等事件；
- 提供 RSS、控制台日志和管理员配置的 HTTPS Webhook；
- 一键打开官方/获准购票入口，但交易仍由用户亲自完成；
- 默认最小权限、本地绑定、粗粒度余票、不存账号或座位图。

## 明确边界

本项目不实现、也不接受以下贡献：

- 自动选座、锁座、下单、支付或循环占用库存；
- CAPTCHA 识别/代答/绕过、风控规避、设备指纹伪造；
- 登录态、Cookie、短信码、支付凭据、账号池或代理池；
- 逆向未公开接口、未经许可抓取页面、绕过 `401/403/429`；
- 座位图、座位号、hold token 等座位级数据。

遇到非 JSON 响应、登录/验证码页、`401/403`、重定向、非白名单域名或私网地址时，实时 feed 会失败关闭并暂停等待人工复核。详见 [安全使用边界](docs/SAFE_USE.md) 与 [威胁模型](docs/THREAT_MODEL.md)。

## 场馆与数据源现状

- 精确场馆：**东莞万达影城华南MALL店**；票务页常写“万达影城（华南MALL-IMAXGT激光店）”。[运营方官方资料](https://www.ruyifilm.com/xwzx/yxyw/e4b9fa33c261e04b49d60fec02716235.html)称其为中国第一家 IMAX GT 激光影院。
- 已确认的官方实时购票入口是[“万达电影”App](https://apps.apple.com/cn/app/%E4%B8%87%E8%BE%BE%E7%94%B5%E5%BD%B1/id517644732)；官方曾公布微信服务号/小程序入口，但上线真实适配前仍需人工复核其当前状态。官方网页影城详情当前不提供匿名实时排片 feed。
- [猫眼影院页](https://www.maoyan.com/cinema/1485) 可供人工浏览和跳转，但其协议禁止未经许可的自动化抓取，所以本仓库不会轮询该页面。
- 淘票票开放平台有排期和锁座 API 文档，但调用需要获批应用的 `app_key`、签名及对应 API 权限，不是匿名公共接口。

项目将优先向运营方或开放平台申请正式权限，见 [数据接入申请路线](docs/APPLY_FOR_ACCESS.md)。

## 30 秒启动

要求 Node.js 22.8 或更高版本（推荐 Node.js 24 LTS）。项目运行时零第三方依赖，不需要安装包。

```bash
npm start
```

打开 <http://127.0.0.1:8787>。默认 `demo` 模式完全离线，不会请求影院或票务平台。它依次重放：

```text
未开售 → 有票（20+）→ 余票紧张（6–20）→ 售罄 → 少量回票（1–5）
```

无令牌的本机 demo 是只读仪表盘，会自动推进场景。若要使用“推进演示”和提醒规则管理，先设置至少 24 字符的随机管理员令牌：

```powershell
$env:ADMIN_TOKEN = [guid]::NewGuid().ToString('N')
npm start
```

管理员令牌只保存在当前页面内存和进程环境中。首个快照只建立基线，不发送提醒。

运行检查：

```bash
npm run check
npm test
```

## 运行模式

| `MODE` | 用途 | 外部网络 | 最小间隔 |
|---|---|---:|---:|
| `demo` | 内置可重放演示 | 无 | 1 秒 |
| `file` | 读取本地标准化 JSON | 无 | 15 秒 |
| `http-json` | 读取公开或书面授权的 HTTPS JSON feed | 只读 GET | 60 秒 |
| `push` | 获授权上游主动推送标准化快照 | 无上游轮询 | 不适用 |

复制 [.env.example](.env.example) 中需要的变量到运行环境。程序不会自动读取 `.env` 文件，以避免把密钥管理隐藏在依赖或魔法行为里。

### 本地文件模式

PowerShell：

```powershell
$env:MODE = 'file'
$env:FEED_FILE = './examples/authorized-feed.example.json'
$env:ADMIN_TOKEN = [guid]::NewGuid().ToString('N')
npm start
```

### 获授权 HTTPS JSON feed

```powershell
$env:MODE = 'http-json'
$env:SOURCE_APPROVED = 'true'
$env:FEED_URL = 'https://partner.example.org/fairseat.json'
$env:ALLOWED_SOURCE_HOSTS = 'partner.example.org'
$env:SOURCE_TERMS_URL = 'https://partner.example.org/api-terms'
$env:CONTACT_EMAIL = 'maintainer@example.org'
$env:POLL_INTERVAL_SECONDS = '120'
$env:ADMIN_TOKEN = [guid]::NewGuid().ToString('N')
npm start
```

`http-json` 只允许无凭据 HTTPS URL、GET、固定域名白名单、无重定向、最多 1 MiB JSON、单请求连接和每日预算。请求间隔只能比 60 秒更慢，不能通过环境变量突破下限。

### 获授权推送模式

```powershell
$env:MODE = 'push'
$env:INGEST_TOKEN = [guid]::NewGuid().ToString('N')
$env:ADMIN_TOKEN = [guid]::NewGuid().ToString('N')
npm start
```

上游向 `POST /api/ingest` 发送标准化 JSON，并使用 `Authorization: Bearer ...`。默认每个令牌最短 5 秒、每日 5,760 次，重复事件有 60 秒通知冷却；超限返回 `429` 与 `Retry-After`。完整 schema 和准入要求见 [Provider 指南](docs/PROVIDER_GUIDE.md)。

## 数据模型

系统只接受场次级、粗粒度可用性：

```json
{
  "schemaVersion": 1,
  "source": { "id": "partner", "name": "获授权数据源", "kind": "licensed-feed" },
  "venue": {
    "id": "wanda-dongguan-south-china-mall",
    "name": "东莞万达影城华南MALL店",
    "timezone": "Asia/Shanghai"
  },
  "generatedAt": "2026-08-15T06:00:00.000Z",
  "showtimes": [{
    "id": "showtime-001",
    "movieTitle": "示例影片",
    "startsAt": "2026-08-16T11:30:00.000Z",
    "auditorium": "IMAX激光GT厅",
    "format": "IMAX GT",
    "availability": "available",
    "quantityBand": "20+",
    "purchaseUrl": "https://www.maoyan.com/cinema/1485",
    "observedAt": "2026-08-15T06:00:00.000Z"
  }]
}
```

`availability`：`unknown | not_on_sale | available | limited | sold_out | cancelled | ended`。

`quantityBand`：`unknown | 1-5 | 6-20 | 20+`。Schema 对顶层、来源、场馆和场次对象采用严格字段白名单；任何未知字段（包括各种座位图、座位号或 hold token 变体）都会被拒绝并要求人工复核。

## HTTP 接口

| 方法与路径 | 说明 |
|---|---|
| `GET /healthz` | 进程存活 |
| `GET /readyz` | 基线存在、来源未暂停且快照仍新鲜时就绪 |
| `GET /api/info` | 模式、数据源、策略和状态 |
| `GET /api/showtimes` | 当前缓存场次 |
| `GET /api/events` | 最近变化事件 |
| `GET /api/subscriptions` | 提醒规则 |
| `POST /api/subscriptions` | 新增提醒，需要管理员权限 |
| `DELETE /api/subscriptions/:id` | 删除提醒，需要管理员权限 |
| `POST /api/poll` | 仅 demo/file 可手工推进；外部源明确禁用 |
| `POST /api/source/resume` | 审核后显式恢复来源，需要管理员权限 |
| `POST /api/ingest` | 仅 push 模式、Bearer 鉴权 |
| `GET /feed.xml` | RSS 2.0 变化订阅 |

默认只绑定 `127.0.0.1`。只有本机 demo 可在无 `ADMIN_TOKEN` 时启动，且此时所有写操作关闭；file/http-json/push、非回环绑定和 Docker 均要求至少 24 字符的管理员令牌。Push 的 `INGEST_TOKEN` 必须与管理员令牌不同。HTTPS 反向代理部署还应设置 `PUBLIC_BASE_URL`。Webhook 目标必须同时出现在独立的 `ALLOWED_WEBHOOK_HOSTS` 中，不能与来源/购票域名重合；私网、回环、链路本地目标和重定向均被拒绝。可使用至少 32 字符且不复用其他令牌的 `WEBHOOK_SECRET` 生成 `X-FairSeat-Signature` HMAC-SHA256 验签。

## 架构与公平性

```mermaid
flowchart LR
  A["公开或获授权数据源"] --> B["只读 Provider"]
  B --> C["标准化与策略校验"]
  C --> D["共享状态存储"]
  D --> E["变化检测与幂等事件"]
  E --> F["同批公平广播"]
  F --> G["官方购票页 人工完成交易"]
```

设计细节见 [架构文档](docs/ARCHITECTURE.md)。单实例 MVP 使用原子写入 JSON 存储，适合个人或小型公益部署；多实例前需换成有租约和事务 Outbox 的数据库。

## Docker

```bash
ADMIN_TOKEN="$(openssl rand -hex 32)" docker compose up --build
```

默认只发布到宿主机 `127.0.0.1:8787`。Compose 不提供固定默认令牌，缺少 `ADMIN_TOKEN` 会直接拒绝启动；任何联网部署还必须置于 HTTPS 反向代理后。详见 [运维指南](docs/OPERATIONS.md)。

## 参与贡献

请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。真实 Provider PR 必须附官方公开文档或书面授权、条款链接、脱敏 fixture、最小轮询间隔和失败关闭测试。没有授权证据的抓取、锁座或绕过实现会直接关闭。

安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要公开披露令牌或可被滥用的接口细节。

## 许可证与声明

代码采用 [GNU Affero General Public License v3.0 only](LICENSE)。部署修改版网络服务时也须向用户提供对应源码。

本项目与万达电影、儒意电影、IMAX、猫眼、淘票票没有隶属或背书关系；名称仅用于准确说明目标影院与兼容入口。数据可能延迟，最终以官方渠道为准。本项目不保证购票成功，也不提供购票优先权。
