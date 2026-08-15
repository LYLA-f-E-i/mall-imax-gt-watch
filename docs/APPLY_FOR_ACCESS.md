# 正式数据接入申请路线

截至 2026-08-15，项目未发现万达/儒意面向匿名客户端开放的实时排片或余票 JSON/RSS/ICS feed。因此真实接入应先走合作或开放平台授权。

## 儒意电影 / 万达影城

- [官方影城页](https://www.ruyifilm.com/gywm/yclb/hndq/gds/0d67c8d4965d11e982dc005056835733.html)
- [联系我们](https://www.ruyifilm.com/lxwm/)
- 商务合作邮箱：`business@ruyifilm.com`

申请建议说明：公益开源、单次共享采集、请求预算、无座位图/锁座、全员同批通知、官方购票跳转、可随时停用和提供审计。

## 淘票票开放平台

开放平台文档存在影院排期、座位图和锁座接口，但“不需要用户授权”不代表匿名可调用；应用仍需 `app_key`、签名和对应 API 权限。

- [影院排期 API 文档](https://developer.alibaba.com/docs/api.htm?apiId=29597)
- [官方 SDK / 权限说明](https://developer.alibaba.com/docs/doc.htm?articleId=101618&docType=1&source=search&treeId=512)

本项目首版先申请排期读取权限，不申请或集成锁座能力。现有排期文档本身不提供粗粒度余票；只有合作方明确提供并允许派生、再分发的聚合值时才接入可用性。聚合必须由合作方在上游完成并直接输出 `quantityBand`，FairSeat 不接收原始座位图或座位号。

## 猫眼

- [目标影院人工浏览页](https://www.maoyan.com/cinema/1485)
- [猫眼平台服务协议](https://m.maoyan.com/terms/terms)

当前协议禁止未经书面许可用爬虫等非正常方式抓取或干扰购票秩序，所以没有书面授权前只作为人工跳转入口。

## 授权记录最小字段

- 授权主体与联系人；
- 允许的接口、字段、用途和部署范围；
- 主机名、最小间隔、日请求预算；
- 生效/到期日与撤销方式；
- 数据保留和再分发限制；
- 事故与停止联系渠道。

公开仓库只提交可公开摘要；原始合同和密钥留在受控存储中。
