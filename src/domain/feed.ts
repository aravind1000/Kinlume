/** Platform-neutral, privacy-projected contracts for Kinlume Signals. */
import type { FeedImageDto } from "./feed-images";
export const SIGNAL_KINDS = ["UPDATE", "BUILDING", "QUESTION", "OFFER", "LOOKING_FOR", "MILESTONE"] as const;
export type SignalKind = typeof SIGNAL_KINDS[number];
export const FEED_VIEWS = ["all", "connections", "help", "saved", "mine"] as const;
export type FeedView = typeof FEED_VIEWS[number];
export type SignalVisibility = "PUBLIC" | "CONNECTIONS_ONLY" | "PRIVATE";
export type SignalAuthor = {
  id: string;
  profile: { firstName: string | null; lastName: string | null; headline: string | null; avatarUrl: string | null };
};
export type SignalViewer = {
  canEdit: boolean; canDelete: boolean; canComment: boolean; canReact: boolean; canReport: boolean;
};
export type SignalPost = {
  id: string; kind: SignalKind; sanitizedBody: string; topics: string[]; linkUrl: string | null;
  visibility: SignalVisibility; createdAt: string; editedAt: string | null;
  isResolved: boolean; commentsLocked: boolean; author: SignalAuthor;
  images: FeedImageDto[];
  viewer: SignalViewer & {
    canRepost: boolean; canHelp: boolean;
    connectionStatus: "NONE" | "CONNECTED" | "PENDING_SENT" | "PENDING_RECEIVED";
  };
  reaction: { count: number; active: boolean }; saved: boolean;
  _count: { comments: number; reposts: number };
  original?: SignalPost | null;
};
export type SignalComment = {
  id: string; postId: string; parentId: string | null; sanitizedBody: string;
  createdAt: string; editedAt: string | null; author: SignalAuthor; viewer: SignalViewer;
  reaction: { count: number; active: boolean }; _count: { replies: number };
};
export type SignalFeed = { posts: SignalPost[]; nextCursor: string | null };
export type SignalComments = { comments: SignalComment[]; nextCursor: string | null };
