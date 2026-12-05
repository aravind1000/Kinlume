import type { Prisma } from "@prisma/client";

/** Viewer-private deletion never changes the other participant's history. */
export function conversationHistoryWhere(historyClearedAt?: Date | null): Prisma.MessageWhereInput {
  return historyClearedAt ? { createdAt: { gt: historyClearedAt } } : {};
}

export function isMessageInHistory(createdAt: Date, historyClearedAt?: Date | null): boolean {
  return !historyClearedAt || createdAt > historyClearedAt;
}
