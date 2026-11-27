/**
 * Central Bootstrap Initializer
 * Starts Fastify server, initializes BullMQ workers, binds lifecycle hooks, and manages graceful shutdowns
 */
import { FastifyInstance } from 'fastify';
import { env } from './config/env.js';
import { buildApp } from './app.js';

let serverInstance: FastifyInstance | null = null;

export async function bootstrap(): Promise<FastifyInstance> {
  const app = await buildApp();
  serverInstance = app;

  const workers: Array<{ close: () => Promise<void> }> = [];
  // Importing BullMQ config creates queues and Redis metadata. Activity mode
  // deliberately never loads it, even if an old WORKERS_ENABLED=true remains.
  const queues = env.GMAIL_SYNC_MODE === 'push'
    ? require('./config/bullmq.js') as typeof import('./config/bullmq.js') : undefined;
  let wakeGmailWorker = () => {};
  app.decorate('wakeGmailWorker', () => wakeGmailWorker());
  let removeSignalListeners = () => {};
  // All close paths, including shutdown(), release workers before their shared
  // command connection. Never pause queues globally or remove retained jobs.
  app.addHook('onClose', async () => {
    removeSignalListeners();
    const errors: unknown[] = [];
    const closeGroup = async (resources: Array<{ close: () => Promise<void> }>) => {
      const results = await Promise.allSettled(resources.map(async resource => resource.close()));
      for (const result of results) {
        if (result.status === 'rejected') errors.push(result.reason);
      }
    };
    await closeGroup(workers);
    await closeGroup(queues?.allQueues || []);
    try {
      if (queues?.queueConnection.status === 'ready') await queues.queueConnection.quit();
      else queues?.queueConnection.disconnect();
    } catch (error) {
      queues?.queueConnection.disconnect();
      errors.push(error);
    }
    serverInstance = null;
    if (errors.length > 0) throw new AggregateError(errors, 'Failed to close queue resources');
  });

  if (queues && env.WORKERS_ENABLED) {
    const { initEmailIngestWorker } = require('./queues/email-ingest.worker.js') as typeof import('./queues/email-ingest.worker.js');
    const { initWatchRenewalWorker } = require('./queues/watch-renewal.worker.js') as typeof import('./queues/watch-renewal.worker.js');
    const { initFollowUpCronWorker } = require('./queues/followup-cron.worker.js') as typeof import('./queues/followup-cron.worker.js');
    const ingestWorker = initEmailIngestWorker();
    const watchWorker = initWatchRenewalWorker();
    wakeGmailWorker = () => ingestWorker.wake();
    workers.push(ingestWorker, watchWorker, initFollowUpCronWorker());
    // The daily schedule stays persisted. Due-work scans pick up its next
    // delayed occurrence without keeping a maintenance worker polling all day.
    try {
      await queues.scheduleDailyWatchRenewal();
      watchWorker.wake();
      app.log.info('Daily Gmail watch-renewal schedule registered.');
    } catch (error) {
      app.log.warn({ err: error }, 'Unable to register daily Gmail watch-renewal schedule.');
    }
  } else {
    app.log.info('Background workers disabled. Gmail sync is available through app activity and Sync now.');
  }

  try {
    const address = await app.listen({
      port: env.PORT,
      host: '0.0.0.0'
    });

    app.log.info(`🚀 ApplyTrack API Server listening at: ${address}`);
    app.log.info(`🩺 Health check available at: ${address}/health`);
    app.log.info(`🌱 Environment: ${env.NODE_ENV}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }

  // Graceful Shutdown Registration
  const handleSignal = async (signal: string) => {
    app.log.info(`Received ${signal}. Initiating graceful shutdown...`);

    // Fastify owns cleanup for workers, queues, Prisma and both Redis sockets.
    try {
      await app.close();
      app.log.info('Server closed cleanly. Goodbye!');
      process.exit(0);
    } catch (closeErr) {
      app.log.error({ closeErr }, 'Error during server shutdown:');
      process.exit(1);
    }
  };

  const onSigint = () => void handleSignal('SIGINT');
  const onSigterm = () => void handleSignal('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  removeSignalListeners = () => {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  };

  return app;
}

export async function shutdown(): Promise<void> {
  if (serverInstance) {
    await serverInstance.close();
  }
}

export default bootstrap;
