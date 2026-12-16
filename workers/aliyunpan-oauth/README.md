# 阿里云盘 OAuth 扫码中转 Worker（开源透明）

为了不在开源客户端中硬编码阿里云盘开放平台的 `ClientSecret`，MarkLoom 将 OAuth 中转逻辑独立为几十行可自部署的 Cloudflare Worker。

## 为什么需要自建或信任该中转？

- `ClientSecret` 属于开发者机密，不能写入前端或桌面端发行包。
- 通过自部署此 Worker，你的扫码授权与 Token 刷新请求完全经过你自己的 Cloudflare 账号，作者与第三方均无法接触你的 `access_token` 或 `refresh_token`。

## 部署步骤

1. 前往[阿里云盘开放平台](https://www.yuque.com/aliyundrive/zpfsiq)注册个人或企业开发者并创建应用，获取 `ClientID` 与 `ClientSecret`。
2. 在本目录执行：

```bash
npx wrangler secret put ALIYUNPAN_CLIENT_ID
npx wrangler secret put ALIYUNPAN_CLIENT_SECRET
npx wrangler deploy
```

3. 将部署得到的 `https://xxx.workers.dev` 填入 MarkLoom「同步设置 -> 阿里云盘 -> OAuth 中转地址」即可使用扫码登录。

## API 端点

- `POST /qrcode`：生成扫码登录二维码（返回 `sid`, `qrCodeUrl`）。
- `GET /qrcode/status?sid=...`：轮询扫码状态（返回 `status`, `authCode`）。
- `POST /token`：使用 `authCode` 换取 `access_token` 与 `refresh_token`。
- `POST /refresh`：使用 `refresh_token` 刷新令牌。
