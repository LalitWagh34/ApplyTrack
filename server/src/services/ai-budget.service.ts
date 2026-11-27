import { prisma } from '@applytrack/database';
import { AiError } from './ai-provider.service.js';

export function aiBudgetLimits() {
  const read = (value: string | undefined, fallback: number) => {
    const parsed = value === undefined || value === '' ? fallback : Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new AiError('AI budget configuration is invalid.', 503);
    return parsed;
  };
  return {
    perUser: read(process.env.AI_DAILY_USER_LIMIT, 3),
    globalTokens: read(process.env.AI_DAILY_GLOBAL_TOKEN_BUDGET, 50_000)
  };
}

export async function reserveAiBudget(userId: string, tokens: number): Promise<void> {
  const { perUser, globalTokens } = aiBudgetLimits();
  const day = new Date().toISOString().slice(0, 10);
  // Global row is locked first in every transaction. A denied user rolls back
  // the global reservation too. Provider calls run only after commit, never in a DB transaction.
  await prisma.$transaction(async transaction => {
    const active = await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "User" WHERE "id" = ${userId} AND "isArchived" = false AND "deletionRequestedAt" IS NULL FOR SHARE`;
    if (!active.length) throw new AiError('This account is unavailable.', 401);
    const global = await transaction.$queryRaw<Array<{ requests: number }>>`
      INSERT INTO "AiUsageCounter" ("scope", "day", "requests", "reservedTokens")
      SELECT 'global', ${day}, 1, ${tokens} WHERE ${tokens} <= ${globalTokens}
      ON CONFLICT ("scope", "day") DO UPDATE SET "requests" = "AiUsageCounter"."requests" + 1,
        "reservedTokens" = "AiUsageCounter"."reservedTokens" + EXCLUDED."reservedTokens"
      WHERE "AiUsageCounter"."reservedTokens" + EXCLUDED."reservedTokens" <= ${globalTokens}
      RETURNING "requests"`;
    if (!global.length) throw new AiError('Today’s shared AI budget is exhausted. Use your own key or a template.', 429);
    const user = await transaction.$queryRaw<Array<{ requests: number }>>`
      INSERT INTO "AiUsageCounter" ("scope", "day", "requests", "reservedTokens")
      SELECT ${`user:${userId}`}, ${day}, 1, ${tokens} WHERE ${perUser} > 0
      ON CONFLICT ("scope", "day") DO UPDATE SET "requests" = "AiUsageCounter"."requests" + 1,
        "reservedTokens" = "AiUsageCounter"."reservedTokens" + EXCLUDED."reservedTokens"
      WHERE "AiUsageCounter"."requests" < ${perUser}
      RETURNING "requests"`;
    if (!user.length) throw new AiError('Your daily AI allowance is used up. Use your own key or a template.', 429);
  });
}

export async function getAiUsage(userId: string) {
  const day = new Date().toISOString().slice(0, 10);
  const { perUser } = aiBudgetLimits();
  const rows = await prisma.$queryRaw<Array<{ requests: number }>>`
    SELECT "requests" FROM "AiUsageCounter" WHERE "scope" = ${`user:${userId}`} AND "day" = ${day}`;
  return { used: rows[0]?.requests || 0, limit: perUser, day, resetsAt: `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z` };
}
