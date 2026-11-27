// Run from the repository root with --env-file=server/.env. Default is read-only.
const path = require('node:path');
const { prisma } = require('@applytrack/database');
const Redis = require(require.resolve('ioredis', { paths: [path.resolve('server')] }));
const apply = process.argv.includes('--apply');
let redis;
(async () => {
  if (!process.env.REDIS_URL) throw new Error('Redis URL is required for the queue preflight.');
  const url = new URL(process.env.REDIS_URL);
  redis = new Redis(process.env.REDIS_URL, { lazyConnect: true, enableReadyCheck: false,
    maxRetriesPerRequest: 0, connectTimeout: 5000, commandTimeout: 5000,
    ...(url.protocol === 'rediss:' || url.hostname.includes('upstash.io') ? { tls: { rejectUnauthorized: true } } : {}) });
  redis.on('error', () => {});
  await redis.connect();
  let runnable = 0;
  for (const name of ['gmail-ingest-queue', 'watch-renewal-queue', 'followup-radar-queue']) {
    const prefix = `bull:${name}:`;
    const [waiting, active, prioritized, delayed, failed, paused] = await Promise.all([
      redis.llen(prefix + 'wait'), redis.llen(prefix + 'active'), redis.zcard(prefix + 'prioritized'),
      redis.zcard(prefix + 'delayed'), redis.zcard(prefix + 'failed'), redis.llen(prefix + 'paused')
    ]);
    runnable += waiting + active + prioritized + paused + (name === 'gmail-ingest-queue' ? delayed : 0);
    console.log(JSON.stringify({ queue: name, waiting, active, prioritized, delayed, failed, paused }));
  }
  const users = await prisma.user.findMany({ where: { googleWatchExpiry: { not: null } }, select: { id: true } });
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', storedWatches: users.length, runnableJobs: runnable, queuedDataPreserved: true }));
  if (!apply) return;
  if (runnable) throw new Error('Runnable jobs remain. Drain/reconcile them before retiring watches.');
  const { gmailService } = require('../dist/services/gmail.service.js');
  let stopped = 0;
  let failed = 0;
  for (const user of users) {
    try { await gmailService.stopWatch(user.id); stopped++; }
    catch { failed++; } // Never print tokens, email addresses or provider error payloads.
  }
  console.log(JSON.stringify({ watchesStopped: stopped, watchesFailed: failed, subscriptionAdminChangeRequired: true }));
  if (failed) process.exitCode = 1;
})().catch(error => {
  console.log(JSON.stringify({ ok: false, reason: error.message === 'Runnable jobs remain. Drain/reconcile them before retiring watches.' ? error.message : 'Watch retirement failed; no queue records were deleted.' }));
  process.exitCode = 1;
}).finally(async () => {
  if (redis?.status === 'ready') await redis.quit().catch(() => redis.disconnect()); else redis?.disconnect();
  await prisma.$disconnect();
});
