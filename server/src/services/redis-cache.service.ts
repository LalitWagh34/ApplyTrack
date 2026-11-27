/**
 * Redis Sync Lock Service
 * Provides atomic mutex locks for Gmail sync debouncing; lists are cached in the browser.
 */
import type Redis from 'ioredis';

class RedisCacheService {
  private client: Redis | null = null;
  // The Fastify plugin owns this socket and closes it with the application.
  public useClient(client: Redis): void {
    this.client = client;
  }

  private get isConnected(): boolean {
    return this.client?.status === 'ready';
  }

  /**
   * Acquires an atomic lock for a given resource (e.g. Gmail sync debounce)
   * Returns true if lock was acquired, false if already locked
   */
  public async acquireLock(lockKey: string, ttlSeconds = 60): Promise<boolean> {
    if (!this.client || !this.isConnected) {
      // If Redis is temporarily unreachable, allow the request to proceed
      return true;
    }
    try {
      const result = await this.client.set(lockKey, 'locked', 'EX', ttlSeconds, 'NX');
      return result === 'OK';
    } catch {
      return true;
    }
  }

  /**
   * Releases an atomic lock manually
   */
  public async releaseLock(lockKey: string): Promise<void> {
    if (!this.client || !this.isConnected) return;
    try {
      await this.client.del(lockKey);
    } catch {
      // Non-blocking fallback
    }
  }
}

export const redisCache = new RedisCacheService();
export default redisCache;
