/**
 * 阿里云盘 OpenAPI OAuth 扫码与令牌刷新中转（Cloudflare Worker）
 * 仅在服务端注入 CLIENT_ID / CLIENT_SECRET，不存储任何用户 Token。
 */

interface Env {
  ALIYUNPAN_CLIENT_ID: string;
  ALIYUNPAN_CLIENT_SECRET: string;
}

const ALIYUN_OPENAPI_BASE = 'https://openapi.alipan.com';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    if (!env.ALIYUNPAN_CLIENT_ID || !env.ALIYUNPAN_CLIENT_SECRET) {
      return jsonResponse({ error: 'Worker 未配置 ALIYUNPAN_CLIENT_ID 或 ALIYUNPAN_CLIENT_SECRET' }, 500);
    }

    try {
      // 1. 生成扫码二维码
      if (pathname === '/qrcode' && request.method === 'POST') {
        const res = await fetch(`${ALIYUN_OPENAPI_BASE}/oauth/authorize/qrcode`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: env.ALIYUNPAN_CLIENT_ID,
            client_secret: env.ALIYUNPAN_CLIENT_SECRET,
            scopes: ['user:base', 'file:all:read', 'file:all:write'],
          }),
        });
        const data = await res.json();
        return jsonResponse(data, res.status);
      }

      // 2. 轮询扫码状态
      if (pathname === '/qrcode/status' && request.method === 'GET') {
        const sid = url.searchParams.get('sid');
        if (!sid) {
          return jsonResponse({ error: '缺少 sid 参数' }, 400);
        }
        const res = await fetch(`${ALIYUN_OPENAPI_BASE}/oauth/qrcode/${encodeURIComponent(sid)}/status`);
        const data = await res.json();
        return jsonResponse(data, res.status);
      }

      // 3. 使用授权码换取 Token
      if (pathname === '/token' && request.method === 'POST') {
        const body = (await request.json()) as { code?: string };
        if (!body.code) {
          return jsonResponse({ error: '缺少 code 参数' }, 400);
        }
        const res = await fetch(`${ALIYUN_OPENAPI_BASE}/oauth/access_token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: env.ALIYUNPAN_CLIENT_ID,
            client_secret: env.ALIYUNPAN_CLIENT_SECRET,
            grant_type: 'authorization_code',
            code: body.code,
          }),
        });
        const data = await res.json();
        return jsonResponse(data, res.status);
      }

      // 4. 刷新 Access Token
      if (pathname === '/refresh' && request.method === 'POST') {
        const body = (await request.json()) as { refresh_token?: string };
        if (!body.refresh_token) {
          return jsonResponse({ error: '缺少 refresh_token 参数' }, 400);
        }
        const res = await fetch(`${ALIYUN_OPENAPI_BASE}/oauth/access_token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: env.ALIYUNPAN_CLIENT_ID,
            client_secret: env.ALIYUNPAN_CLIENT_SECRET,
            grant_type: 'refresh_token',
            refresh_token: body.refresh_token,
          }),
        });
        const data = await res.json();
        return jsonResponse(data, res.status);
      }

      return jsonResponse({ error: 'Not Found' }, 404);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: message }, 502);
    }
  },
};
