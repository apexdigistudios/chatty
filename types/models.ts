import type { ConfessionThemeId } from "@/lib/confession-themes";

/* ───────────── Database and application enums ───────────── */

export type PostType = "public" | "confession";
export type PostStatus = "active" | "flagged" | "removed";
export type ModerationStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "APPROVED"
  | "PENDING_REVIEW"
  | "REJECTED"
  | "ESCALATED"
  | "HIDDEN_UNDER_REVIEW";
export type ReportTargetType = "post" | "comment" | "confession";
export type ReportStatus = "pending" | "resolved";
export type AdminRoleKind = "global_admin" | "school_moderator";
/** Stored lowercase in the live database. Use `schoolTypeLabel()` for display. */
export type SchoolType = "public" | "private" | "mission" | "technical";
export type ReactionKind = "like" | "heart" | "fire" | "laugh" | "clap" | "surprised";
export type ConfessionCategory =
  | "Crush Confession"
  | "School Gist"
  | "Relationship Gist"
  | "Friendship Gist";

/** "School Gist" is stored as the legacy database value "School Secret". */
export const CONFESSION_CATEGORIES: ConfessionCategory[] = [
  "Crush Confession",
  "School Gist",
  "Relationship Gist",
  "Friendship Gist",
];

export function confessionCategoryLabel(category: string): string {
  return category === "School Secret" ? "School Gist" : category;
}

export function storedConfessionCategory(category: string): string {
  return category === "School Gist" ? "School Secret" : category;
}

export const SCHOOL_TYPES: SchoolType[] = ["public", "private", "mission", "technical"];

export function schoolTypeLabel(type: string | null | undefined): string {
  if (!type) return "School";
  return type.charAt(0).toUpperCase() + type.slice(1).toLowerCase();
}

export const MAX_POST_LENGTH = 300;

/* ───────────── Raw rows (as stored) ───────────── */

export interface ProfileRow {
  id: string;
  username: string;
  username_last_changed_at?: string | null;
  school_id: string | null;
  avatar_url: string | null;
  cover_url?: string | null;
  bio: string;
  full_name?: string | null;
  class_form?: string | null;
  website?: string | null;
  is_verified?: boolean | null;
  verified_title?: string | null;
  verified_expires_at?: string | null;
  is_admin?: boolean | null;
  role?: string | null;
  created_at: string;
}

export interface SchoolRow {
  id: string;
  name: string;
  region: string;
  school_type: SchoolType;
  code?: string | null;
  motto?: string | null;
  category?: string | null;
  aliases?: string[];
  normalized_name?: string;
  crest_url: string | null;
  creator_id: string | null;
  created_at: string;
}

export interface AdminRoleRow {
  role: AdminRoleKind;
  school_id: string | null;
}

/* ───────────── View models consumed by the UI ───────────── */

export interface Profile {
  id: string;
  username: string;
  schoolId: string | null;
  avatarUrl: string | null;
  coverUrl: string | null;
  bio: string;
  /** Optional identity fields managed in Account Settings, not onboarding. */
  fullName?: string | null;
  classForm?: string | null;
  website?: string | null;
  isVerified?: boolean;
  verifiedTitle?: string | null;
  verifiedExpiresAt?: string | null;
  isAdmin?: boolean;
  role?: string | null;
  createdAt: string;
}

export interface School {
  id: string;
  name: string;
  /** Derived client-side from `name` (see `shortNameOf`). */
  shortName: string;
  region: string;
  schoolType: SchoolType;
  code?: string | null;
  motto?: string | null;
  category?: string | null;
  aliases?: string[];
  normalizedName?: string;
  crestUrl: string | null;
  creatorId: string | null;
  createdAt: string;
  memberCount: number;
  postCount: number;
}

export type MediaType = "image" | "video";

export interface PollOption {
  id: string;
  text: string;
  voteCount: number;
}

export interface PostPoll {
  id: string;
  question: string;
  createdAt: string;
  options: PollOption[];
  totalVotes: number;
  votedOptionId: string | null;
}

export interface PollDraft {
  question: string;
  options: string[];
}

export interface Post {
  id: string;
  authorId: string;
  isSeed?: boolean;
  authorName: string;
  authorFullName?: string | null;
  authorIsVerified?: boolean;
  authorVerifiedTitle?: string | null;
  authorVerifiedExpiresAt?: string | null;
  authorIsAdmin?: boolean;
  authorRole?: string | null;
  authorAvatar: string | null;
  authorSchoolId: string | null;
  schoolId: string | null;
  schoolName: string;
  schoolShort: string;
  schoolCrest: string | null;
  /** Optional sub-community (club/squad) this gist belongs to. */
  groupId: string | null;
  groupName: string | null;
  groupEmoji: string | null;
  content: string;
  poll?: PostPoll | null;
  mediaUrls: string[];
  mediaTypes?: MediaType[];
  videoThumbnailUrl?: string | null;
  videoThumbnailUrls?: Array<string | null>;
  videoDurations?: Array<number | null>;
  /** Video posts get a custom autoplay-on-scroll player. */
  mediaType: MediaType;
  videoDurationSeconds?: number | null;
  status: PostStatus;
  createdAt: string;
  spotlightStatus?: "active" | null;
  spotlightExpiresAt?: string | null;
  spotlightTargetSchoolIds?: string[] | null;
  isPromoted?: boolean;
  promotedUntil?: string | null;
  promotionStatus?: "active" | "expired";
  likeCount: number;
  seed_likes_count?: number;
  likedByMe: boolean;
  commentCount: number;
  seed_comments_count?: number;
  viewCount?: number;
  seed_views_count?: number;
  shareCount?: number;
}

/** A sub-community inside one SHS (club, squad, geng). */
export interface SchoolGroup {
  id: string;
  schoolId: string;
  name: string;
  description: string;
  emoji: string;
  createdBy: string;
  createdAt: string;
  memberCount: number;
  isMember: boolean;
  postCount: number;
}

/** Public profile view model (no private fields). */
export interface PublicProfile {
  id: string;
  username: string;
  avatarUrl: string | null;
  coverUrl: string | null;
  bio: string;
  fullName?: string | null;
  classForm?: string | null;
  website?: string | null;
  isVerified?: boolean;
  verifiedTitle?: string | null;
  verifiedExpiresAt?: string | null;
  isAdmin?: boolean;
  role?: string | null;
  schoolId: string | null;
  schoolName: string | null;
  schoolShort: string | null;
  schoolCrest: string | null;
  createdAt: string;
  isSeed?: boolean;
}

export interface AdminSeedProfile {
  id: string;
  username: string;
  fullName: string;
  avatarUrl: string | null;
  schoolId: string;
  createdAt: string;
  seedFollowersCount?: number;
}

/* ───────────── Digital Shoutout Postal System ───────────── */

export type ShoutoutStatus = "in_transit" | "arrived" | "delivered";

export interface Shoutout {
  id: string;
  senderId: string;
  senderName: string;
  senderIsVerified?: boolean;
  senderVerifiedTitle?: string | null;
  senderVerifiedExpiresAt?: string | null;
  senderIsAdmin?: boolean;
  senderRole?: string | null;
  senderSchoolId: string | null;
  recipientUserId: string | null;
  recipientSchoolId: string;
  recipientName: string;
  recipientIsVerified?: boolean;
  recipientVerifiedTitle?: string | null;
  recipientVerifiedExpiresAt?: string | null;
  recipientIsAdmin?: boolean;
  recipientRole?: string | null;
  recipientClass: string;
  description: string | null;
  message: string;
  envelopeTheme: string;
  stamp: string;
  status: ShoutoutStatus;
  createdAt: string;
  arrivedAt: string | null;
  deliveredAt: string | null;
  openedAt: string | null;
}

export interface Comment {
  id: string;
  threadType: "post" | "confession";
  threadId: string;
  parentId: string | null;
  authorId: string;
  authorName: string;
  authorAvatar: string | null;
  authorIsVerified?: boolean;
  authorVerifiedTitle?: string | null;
  authorVerifiedExpiresAt?: string | null;
  authorIsAdmin?: boolean;
  authorRole?: string | null;
  authorSchoolId: string | null;
  authorSchoolShort: string | null;
  content: string;
  createdAt: string;
  likesCount: number;
  likedByMe: boolean;
}

export interface CommentThreadTarget {
  type: "post" | "confession";
  id: string;
}

export interface Confession {
  id: string;
  content: string;
  bgStyle?: ConfessionThemeId | null;
  category: ConfessionCategory;
  schoolId: string | null;
  schoolName?: string | null;
  schoolCrestUrl?: string | null;
  moderationStatus: ModerationStatus;
  createdAt: string;
  publishedAt: string | null;
  reactions: Record<ReactionKind, number>;
  myReaction: ReactionKind | null;
  commentCount: number;
  isSeed?: boolean;
  seedUsername?: string | null;
  seedFullName?: string | null;
  seedAvatarUrl?: string | null;
  seedIsVerified?: boolean;
  seedVerifiedTitle?: string | null;
  seedVerifiedExpiresAt?: string | null;
  seedIsAdmin?: boolean;
  seedRole?: string | null;
  mediaUrls?: string[];
  mediaTypes?: MediaType[];
}

export interface ReportTarget {
  preview: string;
  authorName: string | null;
  status: string | null;
  /** For comments, the parent post id so moderators can jump to context. */
  postId?: string;
}

export interface Report {
  id: string;
  reporterId: string;
  reporterName: string;
  targetType: ReportTargetType;
  targetId: string;
  schoolId: string | null;
  reason: string;
  status: ReportStatus;
  createdAt: string;
  target: ReportTarget | null;
}

export const emptyReactions = (): Record<ReactionKind, number> => ({
  like: 0,
  heart: 0,
  fire: 0,
  laugh: 0,
  clap: 0,
  surprised: 0,
});
