export class InsufficientCreditsError extends Error {
  constructor(required, available) {
    super(`Недостаточно кредитов: требуется ${required}, доступно ${available}`);
    this.name = 'InsufficientCreditsError';
    this.code = 'INSUFFICIENT_CREDITS';
    this.required = required;
    this.available = available;
  }
}

export const MODEL_COSTS = Object.freeze({
  'deepseek-v4-1-flash': 1,
  'gemini-4-hydrogen': 1,
  'gpt-6.2-sol': 3,
  'claude-sonnet-5-6': 4,
  'claude-opus-5-6': 10,
  'Doubao-Seedream-5.0-pro': 8,
  'Doubao-Seedance-2.5': 25,
});

function utcDayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Per-user credit quota ledger with:
 * - Automatic daily free credit refresh
 * - Paid credit balance (Telegram Stars / SBP top-up webhooks)
 * - Idempotent payment processing by `paymentId`
 */
export function createQuotaLedger({ dailyFreeCredits = 25, nowFn = () => Date.now() } = {}) {
  const accounts = new Map();
  const processedPayments = new Set();

  function getOrCreate(userId) {
    const key = String(userId);
    const today = utcDayKey(nowFn());
    let acct = accounts.get(key);
    if (!acct) {
      acct = {
        userId: key,
        freeCredits: dailyFreeCredits,
        paidCredits: 0,
        dailyResetDate: today,
        history: [],
      };
      accounts.set(key, acct);
      return acct;
    }

    if (acct.dailyResetDate !== today) {
      acct.freeCredits = dailyFreeCredits;
      acct.dailyResetDate = today;
    }
    return acct;
  }

  function snapshot(acct) {
    return {
      userId: acct.userId,
      freeCredits: acct.freeCredits,
      paidCredits: acct.paidCredits,
      totalCredits: acct.freeCredits + acct.paidCredits,
      dailyResetDate: acct.dailyResetDate,
      ledgerCount: acct.history.length,
    };
  }

  return {
    getCost(modelId) {
      return MODEL_COSTS[modelId] ?? 1;
    },

    getBalance(userId) {
      return snapshot(getOrCreate(userId));
    },

    consume(userId, amount, meta = {}) {
      const cost = Math.max(0, Math.round(Number(amount) || 0));
      const acct = getOrCreate(userId);
      const total = acct.freeCredits + acct.paidCredits;
      if (total < cost) {
        throw new InsufficientCreditsError(cost, total);
      }

      const fromFree = Math.min(acct.freeCredits, cost);
      const fromPaid = cost - fromFree;
      acct.freeCredits -= fromFree;
      acct.paidCredits -= fromPaid;
      acct.history.push({
        type: 'debit',
        cost,
        fromFree,
        fromPaid,
        meta,
        at: nowFn(),
      });

      return {
        spent: cost,
        fromFree,
        fromPaid,
        balance: snapshot(acct),
      };
    },

    refund(userId, { fromFree = 0, fromPaid = 0, reason = 'upstream_error' } = {}) {
      const acct = getOrCreate(userId);
      acct.freeCredits += Math.max(0, Math.round(fromFree));
      acct.paidCredits += Math.max(0, Math.round(fromPaid));
      acct.history.push({
        type: 'refund',
        fromFree,
        fromPaid,
        reason,
        at: nowFn(),
      });
      return snapshot(acct);
    },

    topUp(userId, credits, { provider = 'telegram_stars', paymentId, amountRub = null, stars = null } = {}) {
      const add = Math.round(Number(credits) || 0);
      if (add <= 0) {
        throw new Error('Top-up credits must be positive');
      }
      if (paymentId && processedPayments.has(paymentId)) {
        return {
          applied: false,
          duplicate: true,
          balance: snapshot(getOrCreate(userId)),
        };
      }
      if (paymentId) {
        processedPayments.add(paymentId);
      }
      const acct = getOrCreate(userId);
      acct.paidCredits += add;
      acct.history.push({
        type: 'topup',
        provider,
        paymentId: paymentId || null,
        credits: add,
        amountRub,
        stars,
        at: nowFn(),
      });
      return {
        applied: true,
        duplicate: false,
        balance: snapshot(acct),
      };
    },
  };
}
