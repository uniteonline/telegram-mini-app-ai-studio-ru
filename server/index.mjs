import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { verifyTelegramInitData, TelegramAuthError } from './telegram-auth.mjs';
import { createQuotaLedger, InsufficientCreditsError } from './quota.mjs';
import { createModelseedClient, MODEL_CATALOG } from './modelseed-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEB_DIR = path.resolve(__dirname, '..', 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

export function loadStudioConfig(env = process.env) {
  return {
    port: Number(env.PORT || 3200),
    telegramBotToken: env.TELEGRAM_BOT_TOKEN || '',
    initDataMaxAgeSeconds: Number(env.INITDATA_MAX_AGE_SECONDS || 3600),
    allowDevBypass: String(env.ALLOW_DEV_BYPASS || 'false').toLowerCase() === 'true',
    modelseedOrigin: (env.MODELSEED_ORIGIN || 'https://ruapi.modelseed.dev').replace(/\/+$/, ''),
    modelseedApiKey: env.MODELSEED_API_KEY || '',
    dailyFreeCredits: Number(env.DAILY_FREE_CREDITS || 25),
    paymentWebhookSecret: env.PAYMENT_WEBHOOK_SECRET || '',
  };
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export function createStudioServer(config = loadStudioConfig(), deps = {}) {
  const webDir = deps.webDir || DEFAULT_WEB_DIR;
  const nowSecondsFn = deps.nowSecondsFn || (() => Math.floor(Date.now() / 1000));
  const quota =
    deps.quota ||
    createQuotaLedger({
      dailyFreeCredits: config.dailyFreeCredits,
    });
  const modelseed =
    deps.modelseed ||
    createModelseedClient({
      apiKey: config.modelseedApiKey,
      origin: config.modelseedOrigin,
      fetchImpl: deps.fetchImpl,
    });

  function authenticate(req) {
    const initData = req.headers['x-telegram-init-data'];
    if (initData) {
      return verifyTelegramInitData(String(initData), config.telegramBotToken, {
        maxAgeSeconds: config.initDataMaxAgeSeconds,
        nowSeconds: nowSecondsFn(),
      });
    }
    if (config.allowDevBypass) {
      return {
        user: {
          id: 'dev-local-user',
          firstName: 'Dev',
          lastName: 'Preview',
          username: 'dev_preview',
          languageCode: 'ru',
        },
        authDate: nowSecondsFn(),
        queryId: null,
      };
    }
    throw new TelegramAuthError('Missing X-Telegram-Init-Data header', 'MISSING_INIT_DATA');
  }

  async function serveStatic(res, pathname) {
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safeTarget = path.resolve(webDir, relPath);
    if (!safeTarget.startsWith(webDir)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }
    try {
      const content = await fs.readFile(safeTarget);
      const ext = path.extname(safeTarget);
      res.writeHead(200, {
        'content-type': MIME_TYPES[ext] || 'application/octet-stream',
        'content-length': content.length,
      });
      res.end(content);
    } catch {
      return sendJson(res, 404, { error: 'Not found' });
    }
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          origin: config.modelseedOrigin,
          modelsCount: MODEL_CATALOG.length,
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/models') {
        return sendJson(res, 200, {
          origin: config.modelseedOrigin,
          models: MODEL_CATALOG,
        });
      }

      // Telegram Stars / SBP top-up webhook (server-to-server)
      if (req.method === 'POST' && url.pathname === '/api/payments/webhook') {
        if (config.paymentWebhookSecret) {
          const secret = String(req.headers['x-payment-secret'] || '');
          if (secret !== config.paymentWebhookSecret) {
            return sendJson(res, 401, { error: 'Invalid payment webhook secret' });
          }
        }
        const body = await readJsonBody(req);
        const result = quota.topUp(body.userId, body.credits, {
          provider: body.provider || 'telegram_stars',
          paymentId: body.paymentId,
          amountRub: body.amountRub ?? null,
          stars: body.stars ?? null,
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (url.pathname.startsWith('/api/')) {
        let auth;
        try {
          auth = authenticate(req);
        } catch (err) {
          const status = err instanceof TelegramAuthError ? 401 : 400;
          return sendJson(res, status, { error: err.message, code: err.code || 'AUTH_ERROR' });
        }

        const userId = auth.user.id;

        if (req.method === 'GET' && url.pathname === '/api/quota') {
          return sendJson(res, 200, {
            user: auth.user,
            quota: quota.getBalance(userId),
          });
        }

        if (req.method === 'POST' && url.pathname === '/api/chat') {
          const body = await readJsonBody(req);
          const model = body.model || 'deepseek-v4-1-flash';
          const cost = quota.getCost(model);
          let debit;
          try {
            debit = quota.consume(userId, cost, { action: 'chat', model });
          } catch (err) {
            if (err instanceof InsufficientCreditsError) {
              return sendJson(res, 402, { error: err.message, code: err.code, quota: quota.getBalance(userId) });
            }
            throw err;
          }

          try {
            const reply = await modelseed.chat({
              model,
              messages: body.messages,
              system: body.system,
              maxTokens: body.maxTokens || 1024,
            });
            return sendJson(res, 200, {
              ...reply,
              cost,
              quota: debit.balance,
            });
          } catch (err) {
            quota.refund(userId, { fromFree: debit.fromFree, fromPaid: debit.fromPaid, reason: 'chat_error' });
            return sendJson(res, 502, { error: err.message, quota: quota.getBalance(userId) });
          }
        }

        if (req.method === 'POST' && url.pathname === '/api/image') {
          const body = await readJsonBody(req);
          const model = body.model || 'Doubao-Seedream-5.0-pro';
          const cost = quota.getCost(model);
          let debit;
          try {
            debit = quota.consume(userId, cost, { action: 'image', model });
          } catch (err) {
            if (err instanceof InsufficientCreditsError) {
              return sendJson(res, 402, { error: err.message, code: err.code, quota: quota.getBalance(userId) });
            }
            throw err;
          }

          try {
            const image = await modelseed.generateImage({
              prompt: body.prompt,
              size: body.size || '1024x1024',
              model,
            });
            return sendJson(res, 200, {
              ...image,
              cost,
              quota: debit.balance,
            });
          } catch (err) {
            quota.refund(userId, { fromFree: debit.fromFree, fromPaid: debit.fromPaid, reason: 'image_error' });
            return sendJson(res, 502, { error: err.message, quota: quota.getBalance(userId) });
          }
        }

        if (req.method === 'POST' && url.pathname === '/api/video') {
          const body = await readJsonBody(req);
          const model = body.model || 'Doubao-Seedance-2.5';
          const cost = quota.getCost(model);
          let debit;
          try {
            debit = quota.consume(userId, cost, { action: 'video', model });
          } catch (err) {
            if (err instanceof InsufficientCreditsError) {
              return sendJson(res, 402, { error: err.message, code: err.code, quota: quota.getBalance(userId) });
            }
            throw err;
          }

          try {
            const task = await modelseed.createVideoTask({
              prompt: body.prompt,
              duration: body.duration || 5,
              aspectRatio: body.aspectRatio || '16:9',
              imageUrl: body.imageUrl || null,
              model,
            });
            return sendJson(res, 202, {
              ...task,
              cost,
              quota: debit.balance,
            });
          } catch (err) {
            quota.refund(userId, { fromFree: debit.fromFree, fromPaid: debit.fromPaid, reason: 'video_error' });
            return sendJson(res, 502, { error: err.message, quota: quota.getBalance(userId) });
          }
        }

        if (req.method === 'GET' && url.pathname.startsWith('/api/video/')) {
          const taskId = decodeURIComponent(url.pathname.slice('/api/video/'.length));
          const status = await modelseed.getVideoTask({ taskId });
          return sendJson(res, 200, status);
        }

        return sendJson(res, 404, { error: 'Unknown API endpoint' });
      }

      if (req.method === 'GET') {
        return await serveStatic(res, url.pathname);
      }

      return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadStudioConfig();
  const server = createStudioServer(config);
  server.listen(config.port, () => {
    console.log(
      `[telegram-mini-app-ai-studio-ru] listening on :${config.port} | origin=${config.modelseedOrigin} | devBypass=${config.allowDevBypass}`,
    );
  });
}
