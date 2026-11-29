import type { Post, PostPoll } from "@/types/models";

export const POLL_LIFETIME_MS = 24 * 60 * 60 * 1000;

export function isPollExpired(poll: Pick<PostPoll, "createdAt">, now = Date.now()): boolean {
  const createdAt = Date.parse(poll.createdAt);
  return Number.isFinite(createdAt) && createdAt + POLL_LIFETIME_MS <= now;
}

export function isPostPollExpired(post: Pick<Post, "poll">, now = Date.now()): boolean {
  return Boolean(post.poll && isPollExpired(post.poll, now));
}
