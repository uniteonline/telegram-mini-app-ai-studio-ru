import test from 'node:test';
import assert from 'node:assert/strict';

import {
  signTelegramInitData,
  verifyTelegramInitData,
  TelegramAuthError,
} from '../server/telegram-auth.mjs';
import { createQuotaLedger, InsufficientCreditsError } from '../server/quota.mjs';
import { createModelseedClient } from '../server/modelseed-client.mjs';
import { createStudioServer } from '../server/index.mjs';

const TEST_BOT_TOKEN = '123456789:TEST_TOKEN_ABCDEF1234567890';

function mockJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
    async json() {
      return body;
    },
  };
}

test('Telegram WebApp initData HMAC-SHA256 verification accepts valid signatures and rejects tampering/expiry', () => {
  const nowSec = 1_760_000_000;
  const initData = signTelegramInitData(
    {
      query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
      auth_date: nowSec - 120,
      user: { id: 55112233, first_name: 'Илья', username: 'ilya_dev', language_code: 'ru' },
    },
    TEST_BOT_TOKEN,
  );

  const verified = verifyTelegramInitData(initData, TEST_BOT_TOKEN, {
    maxAgeSeconds: 3600,
    nowSeconds: nowSec,
  });
  assert.equal(verified.user.id, '55112233');
  assert.equal(verified.user.username, 'ilya_dev');
  assert.equal(verified.authDate, nowSec - 120);

  // Tampered payload rejected
  const tampered = initData.replace('ilya_dev', 'evil_user');
  assert.throws(
    () => verifyTelegramInitData(tampered, TEST_BOT_TOKEN, { maxAgeSeconds: 3600, nowSeconds: nowSec }),
    err => err instanceof TelegramAuthError && err.code === 'BAD_SIGNATURE',
  );

  // Wrong bot token rejected
  assert.throws(
    () => verifyTelegramInitData(initData, '999:OTHER_TOKEN', { maxAgeSeconds: 3600, nowSeconds: nowSec }),
    err => err instanceof TelegramAuthError && err.code === 'BAD_SIGNATURE',
  );

  // Expired auth_date rejected
  assert.throws(
    () => verifyTelegramInitData(initData, TEST_BOT_TOKEN, { maxAgeSeconds: 60, nowSeconds: nowSec }),
    err => err instanceof TelegramAuthError && err.code === 'EXPIRED_INIT_DATA',
  );
});

test('Quota ledger manages daily free refresh, consumption priority, refund, and idempotent Stars/SBP top-ups', () => {
  let nowMs = Date.parse('2026-12-20T10:00:00Z');
  const quota = createQuotaLedger({ dailyFreeCredits: 10, nowFn: () => nowMs });

  const initial = quota.getBalance('u-1');
  assert.equal(initial.freeCredits, 10);
  assert.equal(initial.paidCredits, 0);
  assert.equal(initial.totalCredits, 10);

  // Top-up via Telegram Stars (idempotent by paymentId)
  const top1 = quota.topUp('u-1', 50, { provider: 'telegram_stars', paymentId: 'stars_tx_01', stars: 100 });
  assert.equal(top1.applied, true);
  assert.equal(top1.balance.totalCredits, 60);

  const dup = quota.topUp('u-1', 50, { provider: 'telegram_stars', paymentId: 'stars_tx_01', stars: 100 });
  assert.equal(dup.applied, false);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.balance.totalCredits, 60);

  // Consume 15 credits -> drains 10 free first, then 5 paid
  const debit = quota.consume('u-1', 15, { model: 'Doubao-Seedream-5.0-pro' });
  assert.equal(debit.fromFree, 10);
  assert.equal(debit.fromPaid, 5);
  assert.equal(debit.balance.freeCredits, 0);
  assert.equal(debit.balance.paidCredits, 45);

  // Refund restores exact split
  const refunded = quota.refund('u-1', { fromFree: debit.fromFree, fromPaid: debit.fromPaid });
  assert.equal(refunded.freeCredits, 10);
  assert.equal(refunded.paidCredits, 50);

  // Exhaust balance -> InsufficientCreditsError
  assert.throws(() => quota.consume('u-1', 999), InsufficientCreditsError);

  // Next UTC day refreshes dailyFreeCredits while preserving paidCredits
  quota.consume('u-1', 10);
  assert.equal(quota.getBalance('u-1').freeCredits, 0);
  nowMs = Date.parse('2026-12-21T01:00:00Z');
  const nextDay = quota.getBalance('u-1');
  assert.equal(nextDay.freeCredits, 10);
  assert.equal(nextDay.paidCredits, 50);
});

test('Modelseed client dispatches OpenAI, Anthropic Claude, Seedream 5.0 Pro, and Seedance 2.5 protocols accurately', async () => {
  const requests = [];
  const client = createModelseedClient({
    apiKey: 'ms-studio-key',
    origin: 'https://ruapi.modelseed.dev',
    fetchImpl: async (url, init) => {
      requests.push({
        url,
        method: init.method,
        headers: init.headers,
        body: init.body ? JSON.parse(init.body) : null,
      });

      if (url.endsWith('/v1/chat/completions')) {
        return mockJsonResponse({
          choices: [{ message: { content: 'Ответ от DeepSeek / GPT' } }],
          usage: { total_tokens: 42 },
        });
      }
      if (url.endsWith('/v1/messages')) {
        return mockJsonResponse({
          content: [{ type: 'text', text: 'Ответ от Claude Opus 5.6' }],
          usage: { input_tokens: 50, output_tokens: 30 },
        });
      }
      if (url.endsWith('/v1/images/generations')) {
        return mockJsonResponse({
          data: [{ url: 'https://cdn.modelseed.dev/seedream-demo.png', revised_prompt: 'refined' }],
        });
      }
      if (url.endsWith('/v1/videos/generations') && init.method === 'POST') {
        return mockJsonResponse({ id: 'vid_task_777', status: 'queued' }, 202);
      }
      if (url.endsWith('/v1/videos/generations/vid_task_777') && init.method === 'GET') {
        return mockJsonResponse({
          id: 'vid_task_777',
          status: 'succeeded',
          progress: 100,
          video_url: 'https://cdn.modelseed.dev/seedance-demo.mp4',
        });
      }
      throw new Error(`Unexpected request: ${init.method} ${url}`);
    },
  });

  // 1. OpenAI protocol (DeepSeek V4.1 Flash)
  const ds = await client.chat({
    model: 'deepseek-v4-1-flash',
    messages: [{ role: 'user', content: 'Привет!' }],
  });
  assert.equal(ds.protocol, 'openai');
  assert.equal(requests[0].url, 'https://ruapi.modelseed.dev/v1/chat/completions');
  assert.equal(requests[0].headers.authorization, 'Bearer ms-studio-key');
  assert.equal(requests[0].body.model, 'deepseek-v4-1-flash');

  // 2. Anthropic protocol (Claude Opus 5.6 with x-api-key + anthropic-version + cache_control)
  const claude = await client.chat({
    model: 'claude-opus-5-6',
    messages: [{ role: 'user', content: 'Проверь архитектуру' }],
  });
  assert.equal(claude.protocol, 'anthropic');
  assert.equal(requests[1].url, 'https://ruapi.modelseed.dev/v1/messages');
  assert.equal(requests[1].headers['x-api-key'], 'ms-studio-key');
  assert.equal(requests[1].headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(requests[1].body.system[0].cache_control, { type: 'ephemeral' });

  // 3. Seedream 5.0 Pro image generation
  const img = await client.generateImage({ prompt: 'Закат над Байкалом', size: '1280x720' });
  assert.equal(requests[2].url, 'https://ruapi.modelseed.dev/v1/images/generations');
  assert.equal(requests[2].body.model, 'Doubao-Seedream-5.0-pro');
  assert.equal(img.url, 'https://cdn.modelseed.dev/seedream-demo.png');

  // 4. Seedance 2.5 async submit + status poll
  const job = await client.createVideoTask({ prompt: 'Полёт дрона над Кавказом', duration: 5 });
  assert.equal(requests[3].url, 'https://ruapi.modelseed.dev/v1/videos/generations');
  assert.equal(requests[3].body.model, 'Doubao-Seedance-2.5');
  assert.equal(job.taskId, 'vid_task_777');

  const status = await client.getVideoTask({ taskId: job.taskId });
  assert.equal(status.status, 'succeeded');
  assert.equal(status.videoUrl, 'https://cdn.modelseed.dev/seedance-demo.mp4');
});

test('Studio HTTP server enforces Telegram initData auth, deducts credits, handles payment webhooks, and serves web UI', async () => {
  const nowSec = 1_760_000_000;
  const initData = signTelegramInitData(
    {
      auth_date: nowSec - 10,
      user: { id: 880011, first_name: 'Ольга', username: 'olga_tma' },
    },
    TEST_BOT_TOKEN,
  );

  const server = createStudioServer(
    {
      port: 0,
      telegramBotToken: TEST_BOT_TOKEN,
      initDataMaxAgeSeconds: 3600,
      allowDevBypass: false,
      modelseedOrigin: 'https://ruapi.modelseed.dev',
      modelseedApiKey: 'ms-test',
      dailyFreeCredits: 25,
      paymentWebhookSecret: 'pay-sec',
    },
    {
      nowSecondsFn: () => nowSec,
      fetchImpl: async url => {
        if (url.endsWith('/v1/chat/completions')) {
          return mockJsonResponse({
            choices: [{ message: { content: 'Готово! Вот ваш план запуска.' } }],
          });
        }
        return mockJsonResponse({ data: [{ url: 'https://cdn.modelseed.dev/out.png' }] });
      },
    },
  );

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Static TMA index served
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /AI Studio/);

    // Public models catalog
    const modelsRes = await fetch(`${base}/api/models`);
    const modelsJson = await modelsRes.json();
    assert.ok(modelsJson.models.some(m => m.id === 'Doubao-Seedream-5.0-pro'));
    assert.ok(modelsJson.models.some(m => m.id === 'Doubao-Seedance-2.5'));

    // Unauthenticated request rejected
    const unauth = await fetch(`${base}/api/quota`);
    assert.equal(unauth.status, 401);

    // Authenticated chat deducts 3 credits for gpt-6.2-sol
    const chatRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-init-data': initData,
      },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Составь план запуска' }],
      }),
    });
    assert.equal(chatRes.status, 200);
    const chatData = await chatRes.json();
    assert.equal(chatData.cost, 3);
    assert.equal(chatData.quota.totalCredits, 22);

    // Payment top-up webhook via SBP
    const payRes = await fetch(`${base}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payment-secret': 'pay-sec',
      },
      body: JSON.stringify({
        userId: '880011',
        credits: 100,
        provider: 'sbp',
        paymentId: 'sbp_order_991',
        amountRub: 490,
      }),
    });
    assert.equal(payRes.status, 200);
    const payData = await payRes.json();
    assert.equal(payData.balance.totalCredits, 122);
  } finally {
    server.close();
  }
});
