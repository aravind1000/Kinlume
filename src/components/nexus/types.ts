export type PersonRecommendation = {
  id: string;
  receiverId?: string;
  name: string;
  initials: string;
  avatarUrl?: string;
  headline: string;
  location: string;
  score: number;
  confidence?: number;
  evidenceCount?: number;
  algorithmVersion?: string;
  connectionState?: string;
  building: string;
  lookingFor: string;
  canHelpWith: string;
  reasons: string[];
  potentialOutcome?: string;
  suggestedNextStep?: string;
  tags: string[];
  accent: string;
  status?: "online" | "recent" | "offline";
  matchStatus?: string;
  anonymousIntroductionAvailable: boolean;
};

export const relationshipTypes = ["FRIENDSHIP", "MENTORSHIP", "ENTREPRENEURSHIP", "JOB", "COLLABORATION", "LEARNING", "LOCAL_ACTIVITY", "TRAVEL", "NETWORKING"] as const;
export type RelationshipType = (typeof relationshipTypes)[number];
export const feedbackRatings = ["EXTREMELY_USEFUL", "USEFUL", "NEUTRAL", "NOT_USEFUL", "BAD_MATCH"] as const;
export type FeedbackRating = (typeof feedbackRatings)[number];
export type ViewerConnectionFeedback = { rating: FeedbackRating; reason: string | null };
type ConnectionPersonSummary = {
  personId: string;
  name: string;
  initials: string;
  headline: string;
  relationshipType: RelationshipType;
  avatarUrl?: string;
  location?: string;
};
export type ConnectedRow = ConnectionPersonSummary & {
  id: string;
  kind: "connected";
  introduction: string | null;
  connectedAt: string;
  conversationId?: string;
  conversationLastMessageAt: string | null;
  viewerFeedback: ViewerConnectionFeedback | null;
};
export type ConnectionRequestRow = ConnectionPersonSummary & {
  id: string;
  requestId: string;
  kind: "incoming" | "outgoing";
  reason: string;
  commonGround: string | null;
  message: string | null;
  createdAt: string;
};
export type ConnectionRow = ConnectedRow | ConnectionRequestRow;
export type AnonymousIntroductionStatus = "PENDING" | "ACCEPTED" | "DECLINED" | "EXPIRED" | "ENDED" | "REVEALED";
export type AnonymousIntroductionSummary = {
  id: string;
  status: AnonymousIntroductionStatus;
  relationshipType: RelationshipType;
  sharedContext: string;
  durationMinutes: number;
  requestExpiresAt: string;
  direction: "SENT" | "RECEIVED";
  conversationId?: string;
};

export type ChatMessage = {
  id: string;
  body: string;
  time: string;
  createdAt: string;
  mine: boolean;
  sender: string;
  type: string;
  edited: boolean;
  status?: string;
  deliveredAt?: string | null;
  readAt?: string | null;
  attachments: ChatAttachment[];
  avatarUrl?: string | null;
  replyToId?: string;
  reactions?: { emoji: string; count: number; mine: boolean }[];
};

export type ChatAttachment = {
  id: string;
  url: string;
  mimeType: "image/webp" | import("@/domain/message-attachments").MessageFileMime;
  fileName: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  altText: string;
  position: number;
};

export type OpportunitySummary = {
  id: string;
  title: string;
  organization: string;
  type: string;
  location: string;
  mode: string;
  match: number;
  skills: string[];
  deadline: string;
  description: string;
  reasons?: string[];
  budget?: string;
  saved?: boolean;
  applied?: boolean;
  owner?: boolean;
  status?: string;
  expired?: boolean;
};

export type CircleSummary = {
  id: string;
  name: string;
  description: string;
  members: number;
  activeToday: number;
  tags: string[];
  accent: string;
  joined?: boolean;
  membershipStatus?: string;
  category?: string;
  visibility?: "PUBLIC" | "PRIVATE" | "INVITE_ONLY";
  invited?: boolean;
};

export type EventSummary = {
  id: string;
  title: string;
  organizer: string;
  day: string;
  month: string;
  time: string;
  location: string;
  mode: string;
  attendees: number;
  availableSpots?: number | null;
  isFull?: boolean;
  capacity: number;
  tags: string[];
  attending?: boolean;
  rsvpStatus?: string;
  unlimited?: boolean;
  startsAt?: string;
  cancelledAt?: string | null;
  owner?: boolean;
};

export type ConversationSummary = {
  id: string;
  name: string;
  initials: string;
  preview: string;
  time: string;
  unread: number;
  online?: boolean;
  accent: string;
  kind?: "DIRECT" | "GROUP" | "ANONYMOUS";
  peerId?: string;
  connectionId?: string;
  sharedContext?: string;
  anonymous?: boolean;
  revealConsented?: boolean;
  identityRevealed?: boolean;
  expiresAt?: string;
  status?: "ACTIVE" | "ENDED";
  anonymousOrigin?: boolean;
  identityHidden?: boolean;
  avatarUrl?: string | null;
  headline?: string | null;
  inbox?: { starred: boolean; archived: boolean; folder: "FOCUSED" | "OTHER"; markedUnread: boolean };
};
