interface ThreadLink { userId: string; threadId: string; applicationId: string }
export function gmailThreadStore() {
  const links = new Map<string, ThreadLink>();
  const key = (userId: string, threadId: string) => JSON.stringify([userId, threadId]);
  return { links, applicationEmailThread: {
    findUnique: async ({ where }: { where: { userId_threadId: { userId: string; threadId: string } } }) => links.get(key(where.userId_threadId.userId, where.userId_threadId.threadId)) || null,
    createMany: async ({ data }: { data: ThreadLink[] }) => {
      let count = 0;
      for (const link of data) if (!links.has(key(link.userId, link.threadId))) { links.set(key(link.userId, link.threadId), link); count++; }
      return { count };
    }
  } };
}
