import crypto from 'node:crypto';

export class TelegramAuthError extends Error {
  constructor(message, code = 'INVALID_INIT_DATA') {
    super(message);
    this.name = 'TelegramAuthError';
    this.code = code;
  }
}

function deriveSecretKey(botToken) {
  return crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
}

function buildDataCheckString(entries) {
  return entries
    .filter(([k]) => k !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

/**
 * Helper to generate a valid Telegram WebApp `initData` query string (for tests & local tooling).
 */
export function signTelegramInitData(params, botToken) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === 'hash' || value === undefined || value === null) continue;
    search.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  const checkString = buildDataCheckString([...search.entries()]);
  const secretKey = deriveSecretKey(botToken);
  const hash = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');
  search.set('hash', hash);
  return search.toString();
}

/**
 * Verify official Telegram Mini App `window.Telegram.WebApp.initData` HMAC-SHA256 signature
 * and check `auth_date` freshness.
 */
export function verifyTelegramInitData(
  initDataRaw,
  botToken,
  { maxAgeSeconds = 3600, nowSeconds = Math.floor(Date.now() / 1000) } = {},
) {
  if (!initDataRaw || typeof initDataRaw !== 'string') {
    throw new TelegramAuthError('Missing Telegram initData', 'MISSING_INIT_DATA');
  }
  if (!botToken || typeof botToken !== 'string') {
    throw new TelegramAuthError('Server TELEGRAM_BOT_TOKEN is not configured', 'SERVER_MISCONFIGURED');
  }

  const params = new URLSearchParams(initDataRaw);
  const receivedHash = params.get('hash');
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new TelegramAuthError('Missing or malformed Telegram signature hash', 'INVALID_HASH');
  }

  const checkString = buildDataCheckString([...params.entries()]);
  const secretKey = deriveSecretKey(botToken);
  const expectedHashHex = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');

  const receivedBuf = Buffer.from(receivedHash.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHashHex, 'hex');
  if (receivedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(receivedBuf, expectedBuf)) {
    throw new TelegramAuthError('Invalid Telegram initData signature', 'BAD_SIGNATURE');
  }

  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || authDate <= 0) {
    throw new TelegramAuthError('Missing auth_date in Telegram initData', 'INVALID_AUTH_DATE');
  }

  const age = nowSeconds - authDate;
  if (age > maxAgeSeconds) {
    throw new TelegramAuthError(`Telegram initData expired (${age}s > ${maxAgeSeconds}s)`, 'EXPIRED_INIT_DATA');
  }
  if (age < -60) {
    throw new TelegramAuthError('Telegram initData auth_date is in the future', 'FUTURE_AUTH_DATE');
  }

  let user = null;
  const userRaw = params.get('user');
  if (userRaw) {
    try {
      user = JSON.parse(userRaw);
    } catch {
      throw new TelegramAuthError('Malformed user JSON in Telegram initData', 'INVALID_USER');
    }
  }
  if (!user || !user.id) {
    throw new TelegramAuthError('Telegram initData does not contain a user id', 'MISSING_USER');
  }

  return {
    user: {
      id: String(user.id),
      firstName: user.first_name || '',
      lastName: user.last_name || '',
      username: user.username || '',
      languageCode: user.language_code || 'ru',
    },
    authDate,
    queryId: params.get('query_id') || null,
  };
}
