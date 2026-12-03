import { shortNameOf } from "@/lib/media";
import {
  isBrowserOffline,
  readLatestOfflineFeed,
  readOfflineValue,
  writeLatestOfflineFeed,
  writeOfflineValue,
} from "@/lib/offlineCache";
import { countOf, currentUserId, requireUserId, supabase } from "@/lib/supabase";
import { isUserGlobalAdmin } from "@/lib/adminAccess";
import type { Comment, CommentThreadTarget, MediaType, PollDraft, Post, PostStatus } from "@/types/models";
import { fetchBlockedUserIds } from "@/services/blocksService";
import { isVideoFile, uploadPostMedia } from "@/services/storageService";
import { hasActiveVerification } from "@/lib/verification";
import { isVideoUrl } from "@/lib/video";
import { isPostPromoted } from "@/lib/promotions";
import { fetchPollsForPosts } from "@/services/pollsService";
import { dispatchSmsNotification } from "@/services/smsNotificationsService";

const AUTHOR_SELECT = "author:profiles(id, username, avatar_url, school_id)";
const AUTHOR_IDENTITY_SELECT = "author:profiles(id, username, full_name, avatar_url, school_id)";
const AUTHOR_VERIFICATION_SELECT =
  "author:profiles(id, username, avatar_url, school_id, is_verified, verified_title, verified_expires_at, is_admin, role)";
const AUTHOR_IDENTITY_VERIFICATION_SELECT =
  "author:profiles(id, username, full_name, avatar_url, school_id, is_verified, verified_title, verified_expires_at, is_admin, role)";
const VIDEO_DURATION_SELECT = "video_duration_seconds";

const BASE_POST_SELECT = `id, user_id, school_id, content, media_url, post_type, status, created_at,
  ${AUTHOR_SELECT},
  school:schools!posts_school_id_fkey(id, name, crest_url:logo_url),
  likes(count), comments(count)`;

const GROUP_POST_SELECT = `id, user_id, school_id, group_id, content, media_url, post_type, status, created_at,
  ${AUTHOR_SELECT},
  school:schools!posts_school_id_fkey(id, name, crest_url:logo_url),
  group:school_groups(id, name, emoji),
  likes(count), comments(count)`;

const SEED_AUTHOR_SELECT = `, seed_profile_id,
  seed_author:admin_seed_profiles!posts_seed_profile_id_fkey(id, username, full_name, avatar_url, school_id)`;

const SPOTLIGHT_FEED_SLOTS = 3;
let spotlightPromotionsTableAvailable: boolean | null = null;

export const POST_SELECT = BASE_POST_SELECT;

let postAuthorIdentitySupportPromise: Promise<boolean> | null = null;
function supportsPostAuthorIdentity(): Promise<boolean> {
  if (!postAuthorIdentitySupportPromise) {
    postAuthorIdentitySupportPromise = (async () => {
      const { error } = await supabase.from("profiles").select("full_name").limit(1);
      if (error && (error.code === "42703" || error.code === "PGRST204")) return false;
      if (error) throw new Error(error.message);
      return true;
    })();
  }
  return postAuthorIdentitySupportPromise;
}

function supportsColumn(table: "posts" | "profiles", column: string): Promise<boolean> {
  const key = `${table}.${column}`;
  const checks = columnSupportPromises;
  let check = checks.get(key);
  if (!check) {
    check = (async () => {
      const { error } = await supabase.from(table).select(column).limit(1);
      if (error && (error.code === "42703" || error.code === "PGRST204")) return false;
      if (error) throw new Error(error.message);
      return true;
    })();
    checks.set(key, check);
  }
  return check;
}

const columnSupportPromises = new Map<string, Promise<boolean>>();

/**
 * Step 9 adds `posts.group_id` + `school_groups`. Until migration-step9.sql is
 * applied the feed must still load, so the richer select is used only when the
 * table is reachable. Cached for the session.
 */
let groupsSupportPromise: Promise<boolean> | null = null;
export function supportsSchoolGroups(): Promise<boolean> {
  if (!groupsSupportPromise) {
    groupsSupportPromise = (async () => {
      try {
        const { error } = await supabase.from("school_groups").select("id").limit(1);
        if (error && (error.code === "PGRST205" || error.code === "42P01")) return false;
        return true;
      } catch {
        return false;
      }
    })();
  }
  return groupsSupportPromise;
}

let seedProfilesSupportPromise: Promise<boolean> | null = null;
function supportsSeedProfiles(): Promise<boolean> {
  if (!seedProfilesSupportPromise) {
    seedProfilesSupportPromise = (async () => {
      try {
        const [postResult, seedResult] = await Promise.all([
          supabase.from("posts").select("seed_profile_id").limit(1),
          supabase.from("admin_seed_profiles").select("id").limit(1),
        ]);
        if (postResult.error || seedResult.error) return false;
        return true;
      } catch {
        return false;
      }
    })();
  }
  return seedProfilesSupportPromise;
}

let hiddenPostSupportPromise: Promise<boolean> | null = null;
export function supportsPostVisibility(): Promise<boolean> {
  if (!hiddenPostSupportPromise) {
    hiddenPostSupportPromise = (async () => {
      const { error } = await supabase.from("posts").select("is_hidden").limit(1);
      if (error && (error.code === "42703" || error.code === "PGRST204")) return false;
      if (error) throw new Error(error.message);
      return true;
    })();
  }
  return hiddenPostSupportPromise;
}

let postSharesSupportPromise: Promise<boolean> | null = null;
function supportsPostShares(): Promise<boolean> {
  if (!postSharesSupportPromise) {
    postSharesSupportPromise = (async () => {
      const { error } = await supabase.from("post_shares").select("id").limit(1);
      if (error && (error.code === "42P01" || error.code === "PGRST205")) return false;
      if (error) throw new Error(error.message);
      return true;
    })();
  }
  return postSharesSupportPromise;
}

interface PostMediaCapabilities {
  available: boolean;
  supportsMediaType: boolean;
  supportsVideoDuration: boolean;
  supportsVideoThumbnail: boolean;
}

let postMediaCapabilitiesPromise: Promise<PostMediaCapabilities> | null = null;
function postMediaCapabilities(): Promise<PostMediaCapabilities> {
  if (!postMediaCapabilitiesPromise) {
    postMediaCapabilitiesPromise = (async () => {
      const { error } = await supabase
        .from("post_media")
        .select("id, media_url, media_type, video_duration_seconds, video_thumbnail_url, sort_order")
        .limit(1);
      if (!error) return { available: true, supportsMediaType: true, supportsVideoDuration: true, supportsVideoThumbnail: true };
      if (error.code === "42P01" || error.code === "PGRST205") {
        return { available: false, supportsMediaType: false, supportsVideoDuration: false, supportsVideoThumbnail: false };
      }
      if (error.code !== "42703" && error.code !== "PGRST204") throw new Error(error.message);

      const fallback = await supabase
        .from("post_media")
        .select("id, media_url, media_type, video_duration_seconds, sort_order")
        .limit(1);
      if (fallback.error) {
        if (fallback.error.code === "42P01" || fallback.error.code === "PGRST205") {
          return { available: false, supportsMediaType: false, supportsVideoDuration: false, supportsVideoThumbnail: false };
        }
        if (fallback.error.code === "42703" || fallback.error.code === "PGRST204") {
          const basic = await supabase.from("post_media").select("id, media_url, sort_order").limit(1);
          if (basic.error && basic.error.code !== "42P01" && basic.error.code !== "PGRST205") {
            throw new Error(basic.error.message);
          }
          return {
            available: !basic.error,
            supportsMediaType: false,
            supportsVideoDuration: false,
            supportsVideoThumbnail: false,
          };
        }
        throw new Error(fallback.error.message);
      }
      return { available: true, supportsMediaType: true, supportsVideoDuration: true, supportsVideoThumbnail: false };
    })();
  }
  return postMediaCapabilitiesPromise;
}

let seedEngagementSupportPromise: Promise<boolean> | null = null;
function supportsSeedEngagement(): Promise<boolean> {
  if (!seedEngagementSupportPromise) {
    seedEngagementSupportPromise = (async () => {
      const { error } = await supabase
        .from("posts")
        .select("seed_likes_count, seed_comments_count")
        .limit(1);
      if (error && (error.code === "42703" || error.code === "PGRST204")) return false;
      if (error) throw new Error(error.message);
      return true;
    })();
  }
  return seedEngagementSupportPromise;
}

async function selectForGroups(): Promise<string> {
  const [groups, video, videoDuration, videoThumbnail, hidden, shares, seededEngagement, authorIdentity, seededViews, authorVerification, mediaCapabilities, isPromoted, promotedUntil, promotionStatus] = await Promise.all([
    supportsSchoolGroups(),
    supportsColumn("posts", "media_type"),
    supportsColumn("posts", "video_duration_seconds"),
    supportsColumn("posts", "video_thumbnail_url"),
    supportsPostVisibility(),
    supportsPostShares(),
    supportsSeedEngagement(),
    supportsPostAuthorIdentity(),
    supportsColumn("posts", "seed_views_count"),
    supportsColumn("profiles", "is_verified"),
    postMediaCapabilities(),
    supportsColumn("posts", "is_promoted"),
    supportsColumn("posts", "promoted_until"),
    supportsColumn("posts", "promotion_status"),
  ]);
  const seedProfiles = await supportsSeedProfiles();
  const baseSelect = groups ? GROUP_POST_SELECT : BASE_POST_SELECT;
  const authorSelect = authorVerification
    ? authorIdentity ? AUTHOR_IDENTITY_VERIFICATION_SELECT : AUTHOR_VERIFICATION_SELECT
    : authorIdentity ? AUTHOR_IDENTITY_SELECT : AUTHOR_SELECT;
  const select = baseSelect.replace(AUTHOR_SELECT, authorSelect);
  const mediaSelect = mediaCapabilities.available
    ? `, media:post_media(post_id, media_url${mediaCapabilities.supportsMediaType ? ", media_type" : ""}${mediaCapabilities.supportsVideoDuration ? ", video_duration_seconds" : ""}${mediaCapabilities.supportsVideoThumbnail ? ", video_thumbnail_url" : ""}, sort_order)`
    : "";
  const promotionSelect = isPromoted && promotedUntil && promotionStatus
    ? ", is_promoted, promoted_until, promotion_status"
    : "";
  return `${select}${seedProfiles ? SEED_AUTHOR_SELECT : ""}${video ? ", media_type" : ""}${videoDuration ? `, ${VIDEO_DURATION_SELECT}` : ""}${videoThumbnail ? ", video_thumbnail_url" : ""}${hidden ? ", is_hidden" : ""}${shares ? ", post_shares(count)" : ""}${seededEngagement ? ", seed_likes_count, seed_comments_count" : ""}${seededViews ? ", seed_views_count" : ""}${promotionSelect}${mediaSelect}`;
}

export interface RawPost {
  id: string;
  user_id: string;
  seed_profile_id?: string | null;
  school_id: string | null;
  group_id?: string | null;
  content: string;
  media_url: string | null;
  media_type?: "image" | "video" | null;
  video_duration_seconds?: number | null;
  video_thumbnail_url?: string | null;
  post_type: "public" | "confession";
  status: PostStatus;
  is_hidden?: boolean;
  created_at: string;
  author: {
    id: string;
    username: string;
    full_name?: string | null;
    avatar_url: string | null;
    school_id?: string | null;
    is_verified?: boolean | null;
    verified_title?: string | null;
    verified_expires_at?: string | null;
    is_admin?: boolean | null;
    role?: string | null;
  } | null;
  seed_author?: { id: string; username: string; full_name: string; avatar_url: string | null; school_id: string } | null;
  school: { id: string; name: string; crest_url: string | null } | null;
  group?: { id: string; name: string; emoji: string } | null;
  likes: { count: number }[];
  comments: { count: number }[];
  post_shares?: { count: number }[];
  media?: RawPostMedia[];
  seed_likes_count?: number;
  seed_comments_count?: number;
  seed_views_count?: number;
  is_promoted?: boolean;
  promoted_until?: string | null;
  promotion_status?: "active" | "expired";
}

interface RawPostMedia {
  post_id: string;
  media_url: string;
  media_type?: MediaType;
  video_duration_seconds?: number | null;
  video_thumbnail_url?: string | null;
  sort_order: number;
}

interface SpotlightPromotionRow {
  id: string;
  post_id: string;
  user_id: string;
  target_school_ids: string[] | null;
  started_at: string;
  expires_at: string;
  created_at: string;
}

export function mapPost(row: RawPost, liked: boolean): Post {
  const schoolName = row.school?.name ?? (row.school_id ? "School" : "Gist me");
  const seedAuthor = row.seed_author ?? null;
  return {
    id: row.id,
    authorId: seedAuthor?.id ?? row.user_id,
    isSeed: Boolean(seedAuthor),
    authorName: seedAuthor?.username ?? row.author?.username ?? "student",
    authorFullName: seedAuthor?.full_name ?? row.author?.full_name ?? null,
    authorIsVerified: row.author?.is_verified === true,
    authorVerifiedTitle: row.author?.verified_title ?? null,
    authorVerifiedExpiresAt: row.author?.verified_expires_at ?? null,
    authorIsAdmin: row.author?.is_admin ?? false,
    authorRole: row.author?.role ?? null,
    authorAvatar: seedAuthor?.avatar_url ?? row.author?.avatar_url ?? null,
    authorSchoolId: seedAuthor?.school_id ?? row.author?.school_id ?? row.school_id,
    schoolId: row.school_id,
    schoolName,
    schoolShort: row.school ? shortNameOf(schoolName) : row.school_id ? "SHS" : "Community",
    schoolCrest: row.school?.crest_url ?? null,
    groupId: row.group_id ?? row.group?.id ?? null,
    groupName: row.group?.name ?? null,
    groupEmoji: row.group?.emoji ?? null,
    content: row.content,
    mediaUrls: row.media_url ? [row.media_url] : [],
    mediaTypes: row.media_url
      ? [row.media_type === "video" || isVideoUrl(row.media_url) ? "video" : row.media_type ?? "image"]
      : [],
    videoDurations: row.media_url ? [row.video_duration_seconds ?? null] : [],
    videoThumbnailUrl: row.video_thumbnail_url ?? null,
    videoThumbnailUrls: row.media_url ? [row.video_thumbnail_url ?? null] : [],
    mediaType: row.media_type === "video" || isVideoUrl(row.media_url ?? "")
      ? "video"
      : row.media_type ?? "image",
    videoDurationSeconds: row.video_duration_seconds ?? null,
    status: row.status,
    createdAt: row.created_at,
    spotlightStatus: null,
    spotlightExpiresAt: null,
    spotlightTargetSchoolIds: null,
    isPromoted: row.is_promoted === true &&
      row.promotion_status === "active" &&
      typeof row.promoted_until === "string" &&
      Date.parse(row.promoted_until) > Date.now(),
    promotedUntil: row.promoted_until ?? null,
    promotionStatus: row.is_promoted === true &&
      row.promotion_status === "active" &&
      typeof row.promoted_until === "string" &&
      Date.parse(row.promoted_until) > Date.now()
      ? "active"
      : "expired",
    likeCount: countOf(row.likes) + (row.seed_likes_count ?? 0),
    seed_likes_count: row.seed_likes_count ?? 0,
    likedByMe: liked,
    commentCount: countOf(row.comments) + (row.seed_comments_count ?? 0),
    seed_comments_count: row.seed_comments_count ?? 0,
    viewCount: row.seed_views_count ?? 0,
    seed_views_count: row.seed_views_count ?? 0,
    shareCount: countOf(row.post_shares),
  };
}

/** Adds viewer-specific like state to posts with embedded media and school data. */
export async function hydrateLikes(rows: RawPost[]): Promise<Post[]> {
  if (rows.length === 0) return [];
  const [userId, mediaCapabilities] = await Promise.all([
    currentUserId(),
    postMediaCapabilities(),
  ]);
  let likedIds = new Set<string>();
  const mediaByPostId = new Map<string, RawPostMedia[]>();
  const requests: Promise<void>[] = [];
  if (userId) {
    requests.push((async () => {
      const { data, error } = await supabase
      .from("likes")
      .select("post_id")
      .eq("user_id", userId)
      .in("post_id", rows.map((row) => row.id));
      if (error) throw new Error(error.message);
      likedIds = new Set((data ?? []).map((like: { post_id: string }) => like.post_id));
    })());
  }
  if (mediaCapabilities.available) {
    requests.push((async () => {
      const columns = [
        "post_id",
        "media_url",
        "sort_order",
        ...(mediaCapabilities.supportsMediaType ? ["media_type"] : []),
        ...(mediaCapabilities.supportsVideoDuration ? ["video_duration_seconds"] : []),
        ...(mediaCapabilities.supportsVideoThumbnail ? ["video_thumbnail_url"] : []),
      ];
      const { data, error } = await supabase
        .from("post_media")
        .select(columns.join(", "))
        .in("post_id", rows.map((row) => row.id))
        .order("sort_order", { ascending: true })
        .returns<RawPostMedia[]>();
      if (error) throw new Error(error.message);
      for (const media of data ?? []) {
        const items = mediaByPostId.get(media.post_id) ?? [];
        items.push(media);
        mediaByPostId.set(media.post_id, items);
      }
    })());
  }
  await Promise.all(requests);
  const pollsByPostId = await fetchPollsForPosts(rows.map((row) => row.id), userId);

  const hydrated: Post[] = rows.map((row) => {
    const post = {
      ...mapPost(row, likedIds.has(row.id)),
      poll: pollsByPostId.get(row.id) ?? null,
    };
    const itemsByUrl = new Map<string, RawPostMedia>();
    for (const item of [...(row.media ?? []), ...(mediaByPostId.get(row.id) ?? [])]) {
      itemsByUrl.set(item.media_url, item);
    }
    if (row.media_url && !itemsByUrl.has(row.media_url)) {
      itemsByUrl.set(row.media_url, {
        post_id: row.id,
        media_url: row.media_url,
        media_type: row.media_type ?? undefined,
        video_duration_seconds: row.video_duration_seconds,
        video_thumbnail_url: row.video_thumbnail_url,
        sort_order: -1,
      });
    }
    const items = [...itemsByUrl.values()].sort((left, right) => left.sort_order - right.sort_order);
    if (items.length === 0) return post;
    return {
      ...post,
      mediaUrls: items.map((item) => item.media_url),
      mediaTypes: items.map((item) =>
        item.media_type === "video" || isVideoUrl(item.media_url) ? "video" : item.media_type ?? "image"
      ),
      videoDurations: items.map((item) => item.video_duration_seconds ?? null),
      videoThumbnailUrls: items.map((item) => item.video_thumbnail_url ?? null),
      videoThumbnailUrl: items[0]!.video_thumbnail_url ?? null,
      mediaType: items[0]!.media_type === "video" || isVideoUrl(items[0]!.media_url)
        ? "video"
        : items[0]!.media_type ?? "image",
      videoDurationSeconds: items[0]!.video_duration_seconds ?? null,
    };
  });
  return hydrated;
}

export interface FeedQuery {
  schoolId?: string | null;
  /** Filter to one school club/squad (requires migration-step9). */
  groupId?: string | null;
  authorId?: string | null;
  authorIds?: string[];
  /** Include flagged/removed rows (RLS still decides visibility). */
  includeModerated?: boolean;
  search?: string;
  tag?: string;
  /** Excludes active promoted posts but does not place them in the result. */
  includeSpotlight?: boolean;
  excludePostIds?: string[];
  postIds?: string[];
  limit?: number;
  offset?: number;
}

export function sortPostsNewestFirst(posts: Post[]): Post[] {
  return [...posts].sort((left, right) => {
    const promotionDifference = Number(isPostPromoted(right)) - Number(isPostPromoted(left));
    if (promotionDifference) return promotionDifference;
    const spotlightDifference = Number(right.spotlightStatus === "active") - Number(left.spotlightStatus === "active");
    if (spotlightDifference) return spotlightDifference;
    const verificationDifference = Number(hasActiveVerification({
      isVerified: right.authorIsVerified,
      verifiedExpiresAt: right.authorVerifiedExpiresAt,
      isAdmin: right.authorIsAdmin,
      role: right.authorRole,
    })) - Number(hasActiveVerification({
      isVerified: left.authorIsVerified,
      verifiedExpiresAt: left.authorVerifiedExpiresAt,
      isAdmin: left.authorIsAdmin,
      role: left.authorRole,
    }));
    if (verificationDifference) return verificationDifference;
    const dateDifference = Date.parse(right.createdAt) - Date.parse(left.createdAt);
    return dateDifference || right.id.localeCompare(left.id);
  });
}

async function fetchFeedOnline(query: FeedQuery): Promise<Post[]> {
  if (query.authorIds && query.authorIds.length === 0) return [];
  if (query.postIds && query.postIds.length === 0) return [];
  const limit = query.limit ?? 10;
  const offset = query.offset ?? 0;
  const [blockedUserIds, userId, supportsHiddenPosts] = await Promise.all([
    fetchBlockedUserIds(),
    currentUserId(),
    supportsPostVisibility(),
  ]);
  const blocked = new Set(blockedUserIds);
  const select = await selectForGroups();
  const tag = query.tag?.trim().replace(/^#/, "").toLowerCase();

  let promotedPosts: Post[] = [];
  let promotedPostIds: string[] = [];
  if (!query.postIds && !query.authorId && !query.groupId && !query.tag && spotlightPromotionsTableAvailable !== false) {
    let viewerSchoolId = query.schoolId ?? null;
    if (!viewerSchoolId && userId) {
      const { data: viewer, error: viewerError } = await supabase
        .from("profiles")
        .select("school_id")
        .eq("id", userId)
        .maybeSingle<{ school_id: string | null }>();
      if (viewerError) throw new Error(viewerError.message);
      viewerSchoolId = viewer?.school_id ?? null;
    }

    const now = new Date().toISOString();
    const { data: promotionRows, error: promotionError } = await supabase
      .from("spotlight_promotions")
      .select("id, post_id, user_id, target_school_ids, started_at, expires_at, created_at")
      .eq("status", "active")
      .lte("started_at", now)
      .gt("expires_at", now)
      .order("created_at", { ascending: false })
      .limit(40)
      .returns<SpotlightPromotionRow[]>();
    if (promotionError) {
      if (promotionError.code === "42P01" || promotionError.code === "PGRST205") {
        spotlightPromotionsTableAvailable = false;
      } else {
        throw new Error(promotionError.message);
      }
    } else {
      spotlightPromotionsTableAvailable = true;
      const eligiblePromotions = (promotionRows ?? []).filter((promotion) => {
        if (blocked.has(promotion.user_id)) return false;
        if (query.excludePostIds?.includes(promotion.post_id)) return false;
        const targets = promotion.target_school_ids;
        if (!targets || targets.length === 0) return true;
        return viewerSchoolId !== null && targets.includes(viewerSchoolId);
      });
      const candidateIds = eligiblePromotions.map((promotion) => promotion.post_id);
      if (candidateIds.length > 0) {
        let promotedQuery = supabase
          .from("posts")
          .select(select)
          .in("id", candidateIds)
          .eq("post_type", "public")
          .eq("status", "active");
        if (supportsHiddenPosts) promotedQuery = promotedQuery.eq("is_hidden", false);
        const { data: rows, error } = await promotedQuery.returns<RawPost[]>();
        if (error) throw new Error(error.message);

        const promotionsByPostId = new Map<string, SpotlightPromotionRow>();
        const promotionOrder = new Map<string, number>();
        for (const promotion of eligiblePromotions) {
          if (!promotionsByPostId.has(promotion.post_id)) {
            promotionsByPostId.set(promotion.post_id, promotion);
            promotionOrder.set(promotion.post_id, promotionOrder.size);
          }
        }
        const eligibleRows = (rows ?? []).filter((row) =>
          !blocked.has(row.user_id) &&
          (!query.search?.trim() || row.content.toLowerCase().includes(query.search.trim().toLowerCase())) &&
          (!query.tag || extractHashtags(row.content).includes(query.tag.trim().replace(/^#/, "").toLowerCase()))
        );
        const mappedPromoted = await hydrateLikes(eligibleRows);
        const activePromotedPosts = mappedPromoted
          .map((post) => {
            const promotion = promotionsByPostId.get(post.id);
            return {
              ...post,
              isPromoted: true,
              promotedUntil: promotion?.expires_at ?? null,
              promotionStatus: "active" as const,
              spotlightStatus: "active" as const,
              spotlightExpiresAt: promotion?.expires_at ?? null,
              spotlightTargetSchoolIds: promotion?.target_school_ids ?? null,
            };
          })
          .sort((left, right) =>
            (promotionOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
            (promotionOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER)
          );
        const spotlightCandidates = activePromotedPosts.slice(0, SPOTLIGHT_FEED_SLOTS);
        promotedPostIds = spotlightCandidates.map((post) => post.id);
        if (offset === 0 && query.includeSpotlight !== false) {
          promotedPosts = spotlightCandidates.slice(0, limit);
          promotedPostIds = promotedPosts.map((post) => post.id);
        }
      }
    }
  }

  const organicLimit = Math.max(0, limit - promotedPosts.length);
  if (organicLimit === 0) return sortPostsNewestFirst(promotedPosts);
  const supportsGroups = await supportsSchoolGroups();
  let request = supabase
    .from("posts")
    .select(select)
    .eq("post_type", "public")
    .order("created_at", { ascending: false })
    .range(offset, offset + organicLimit - 1);
  if (supportsHiddenPosts) request = request.eq("is_hidden", false);

  if (!query.includeModerated) request = request.eq("status", "active");
  if (query.schoolId) request = request.eq("school_id", query.schoolId);
  if (query.postIds) request = request.in("id", query.postIds);
  if (query.groupId && supportsGroups) request = request.eq("group_id", query.groupId);
  if (query.authorId) {
    if (await supportsSeedProfiles()) {
      request = request.or(
        `and(user_id.eq.${query.authorId},seed_profile_id.is.null),seed_profile_id.eq.${query.authorId}`
      );
    } else {
      request = request.eq("user_id", query.authorId);
    }
  }
  if (query.authorIds) request = request.in("user_id", query.authorIds);
  const excludedIds = [...new Set(query.excludePostIds ?? [])].filter((id) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
  );
  if (excludedIds.length > 0) {
    request = request.not("id", "in", `(${excludedIds.join(",")})`);
  }
  if (query.search?.trim()) request = request.ilike("content", `%${query.search.trim()}%`);
  if (tag) {
    const hashtagsSupported = await supportsPostHashtags();
    if (hashtagsSupported) request = request.contains("hashtags", [tag]);
    else request = request.ilike("content", `%#${tag}%`);
  }
  if (blockedUserIds.length > 0) {
    request = request.not(
      "user_id",
      "in",
      `(${blockedUserIds.map((id) => `"${id}"`).join(",")})`
    );
  }
  if (promotedPostIds.length > 0) {
    request = request.not(
      "id",
      "in",
      `(${promotedPostIds.map((id) => `"${id}"`).join(",")})`
    );
  }

  const { data, error } = await request.returns<RawPost[]>();
  if (error) throw new Error(error.message);
  let organicPosts = await hydrateLikes(data ?? []);
  if (tag) organicPosts = organicPosts.filter((post) => extractHashtags(post.content).includes(tag));
  return sortPostsNewestFirst([...promotedPosts, ...organicPosts]);
}

let postHashtagsSupportPromise: Promise<boolean> | null = null;
function supportsPostHashtags(): Promise<boolean> {
  if (!postHashtagsSupportPromise) {
    postHashtagsSupportPromise = (async () => {
      const { error } = await supabase.from("posts").select("hashtags").limit(1);
      if (error && (error.code === "42703" || error.code === "PGRST204")) return false;
      if (error) throw new Error(error.message);
      return true;
    })();
  }
  return postHashtagsSupportPromise;
}

function extractHashtags(content: string): string[] {
  return [...content.matchAll(/#([A-Za-z0-9_]{1,50})/g)].map((match) => match[1]!.toLowerCase());
}

function feedCacheKey(query: FeedQuery, userId: string | null): string {
  return `feed:${userId ?? "guest"}:${JSON.stringify({
    schoolId: query.schoolId ?? null,
    groupId: query.groupId ?? null,
    authorId: query.authorId ?? null,
    authorIds: query.authorIds ? [...query.authorIds].sort() : undefined,
    includeModerated: query.includeModerated ?? false,
    search: query.search?.trim() ?? "",
    tag: query.tag?.trim().replace(/^#/, "").toLowerCase() ?? "",
    includeSpotlight: query.includeSpotlight ?? true,
    excludePostIds: query.excludePostIds ? [...query.excludePostIds].sort() : [],
    postIds: query.postIds ? [...query.postIds].sort() : [],
    limit: query.limit ?? 10,
    offset: query.offset ?? 0,
  })}`;
}

function refreshCachedSpotlights(posts: Post[]): Post[] {
  const now = Date.now();
  return posts.map((post) => {
    if (post.isPromoted && post.promotedUntil && Date.parse(post.promotedUntil) <= now) {
      return {
        ...post,
        isPromoted: false,
        promotionStatus: "expired" as const,
        spotlightStatus: null,
        spotlightExpiresAt: null,
      };
    }
    return post.spotlightStatus === "active" &&
      post.spotlightExpiresAt &&
      Date.parse(post.spotlightExpiresAt) <= now
      ? { ...post, spotlightStatus: null, spotlightExpiresAt: null }
      : post;
  });
}

export async function fetchFeed(query: FeedQuery = {}): Promise<Post[]> {
  const userId = await currentUserId();
  const key = feedCacheKey(query, userId);

  if (isBrowserOffline()) {
    const cached = await readOfflineValue<Post[]>(key);
    if (cached) {
      const authorFiltered = query.authorId
        ? cached.filter((post) => post.authorId === query.authorId)
        : cached;
      const excludedIds = new Set(query.excludePostIds ?? []);
      const requestedIds = query.postIds ? new Set(query.postIds) : null;
      return sortPostsNewestFirst(refreshCachedSpotlights(authorFiltered))
        .filter((post) => !excludedIds.has(post.id) && (!requestedIds || requestedIds.has(post.id)));
    }
    const latest = await readLatestOfflineFeed<Post>(userId);
    if (latest) {
      const filtered = latest.filter((post) =>
        (!query.schoolId || post.schoolId === query.schoolId) &&
        (!query.groupId || post.groupId === query.groupId) &&
        (!query.authorId || post.authorId === query.authorId) &&
        (!query.authorIds || query.authorIds.includes(post.authorId)) &&
        (!(query.excludePostIds?.length) || !query.excludePostIds.includes(post.id)) &&
        (!query.postIds || query.postIds.includes(post.id)) &&
        (!query.search?.trim() || post.content.toLowerCase().includes(query.search.trim().toLowerCase())) &&
        (!query.tag || extractHashtags(post.content).includes(query.tag.trim().replace(/^#/, "").toLowerCase())) &&
        (query.includeModerated || post.status === "active")
      );
      return sortPostsNewestFirst(refreshCachedSpotlights(filtered))
        .slice(query.offset ?? 0, (query.offset ?? 0) + (query.limit ?? 10));
    }
    throw new Error("You are offline and this feed has not been cached on this device.");
  }

  try {
    const posts = sortPostsNewestFirst(await fetchFeedOnline(query));
    try {
      await writeOfflineValue(key, posts);
    } catch (error) {
      console.warn("Could not save this feed for offline use.", error);
    }
    if (
      query.offset === undefined &&
      (query.limit ?? 10) >= 50 &&
      !query.schoolId &&
      !query.groupId &&
      !query.authorId &&
      !query.authorIds &&
      !query.search
      && !query.tag
    ) {
      try {
        await writeLatestOfflineFeed(userId, posts);
      } catch (error) {
        console.warn("Could not save the latest feed for offline use.", error);
      }
    }
    return posts;
  } catch (error) {
    if (!isBrowserOffline()) throw error;
    const cached = await readOfflineValue<Post[]>(key);
    if (cached) {
      const authorFiltered = query.authorId
        ? cached.filter((post) => post.authorId === query.authorId)
        : cached;
      return sortPostsNewestFirst(refreshCachedSpotlights(authorFiltered));
    }
    const latest = await readLatestOfflineFeed<Post>(userId);
    if (latest) {
      const filtered = latest.filter((post) =>
        (!query.schoolId || post.schoolId === query.schoolId) &&
        (!query.groupId || post.groupId === query.groupId) &&
        (!query.authorId || post.authorId === query.authorId) &&
        (!query.authorIds || query.authorIds.includes(post.authorId)) &&
        (!query.search?.trim() || post.content.toLowerCase().includes(query.search.trim().toLowerCase())) &&
        (!query.tag || extractHashtags(post.content).includes(query.tag.trim().replace(/^#/, "").toLowerCase())) &&
        (query.includeModerated || post.status === "active")
      );
      return sortPostsNewestFirst(refreshCachedSpotlights(filtered))
        .slice(
        query.offset ?? 0,
        (query.offset ?? 0) + (query.limit ?? 10)
      );
    }
    throw error;
  }
}

/** Smart Trending: only gists that have crossed 1,000 likes. */
export const TRENDING_LIKE_THRESHOLD = 1000;

/** Cached so a project without migration-step9 does not 404 on every Trending visit. */
let likeCountsViewAvailable: boolean | null = null;

export async function fetchTrendingPosts(
  threshold = TRENDING_LIKE_THRESHOLD,
  limit = 20
): Promise<Post[]> {
  if (likeCountsViewAvailable !== false) try {
    const { data, error } = await supabase
      .from("post_like_counts")
      .select("post_id, likes_count")
      .gte("likes_count", threshold)
      .order("likes_count", { ascending: false })
      .limit(limit)
      .returns<Array<{ post_id: string; likes_count: number }>>();
    if (error && (error.code === "PGRST205" || error.code === "42P01")) {
      likeCountsViewAvailable = false;
    }
    if (!error && data) {
      const ids = data.map((row) => row.post_id);
      if (ids.length === 0) return [];
      const select = await selectForGroups();
      const supportsHiddenPosts = await supportsPostVisibility();
      let postsQuery = supabase
        .from("posts")
        .select(select)
        .in("id", ids)
        .eq("status", "active");
      if (supportsHiddenPosts) postsQuery = postsQuery.eq("is_hidden", false);
      const blockedUserIds = await fetchBlockedUserIds();
      if (blockedUserIds.length > 0) {
        postsQuery = postsQuery.not(
          "user_id",
          "in",
          `(${blockedUserIds.map((id) => `"${id}"`).join(",")})`
        );
      }
      const { data: posts, error: postsError } = await postsQuery.returns<RawPost[]>();
      if (postsError) throw new Error(postsError.message);
      const rank = new Map(data.map((row, index) => [row.post_id, index]));
      const ordered = [...(posts ?? [])].sort(
        (a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)
      );
      return hydrateLikes(ordered);
    }
  } catch {
    // View missing (migration pending) → fall through to the client-side filter.
  }

  const candidates = await fetchFeed({ limit: 50 });
  return candidates
    .filter((post) => post.likeCount >= threshold)
    .sort((a, b) => b.likeCount - a.likeCount)
    .slice(0, limit);
}

export async function fetchPopularGists(limit = 8): Promise<Post[]> {
  const { data: popular, error: countError } = await supabase
    .from("post_like_counts")
    .select("post_id, likes_count")
    .gt("likes_count", 100)
    .order("likes_count", { ascending: false })
    .limit(limit)
    .returns<Array<{ post_id: string; likes_count: number }>>();
  if (countError && countError.code !== "PGRST205" && countError.code !== "42P01") {
    throw new Error(countError.message);
  }
  if (countError) {
    return (await fetchFeed({ limit: 15 }))
      .filter((post) => post.likeCount > 100)
      .sort((a, b) => b.likeCount - a.likeCount)
      .slice(0, limit);
  }
  if (!popular?.length) return [];

  const select = await selectForGroups();
  const supportsHiddenPosts = await supportsPostVisibility();
  let request = supabase
    .from("posts")
    .select(select)
    .in("id", popular.map((item) => item.post_id))
    .eq("status", "active");
  if (supportsHiddenPosts) request = request.eq("is_hidden", false);
  const { data, error } = await request.returns<RawPost[]>();
  if (error) throw new Error(error.message);
  const order = new Map(popular.map((item, index) => [item.post_id, index]));
  const ordered = [...(data ?? [])].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return hydrateLikes(ordered);
}

/** Highest-liked gists right now — shown as a labelled fallback when trending is empty. */
export async function fetchTopByLikes(limit = 4): Promise<Post[]> {
  const candidates = await fetchFeed({ limit: 40 });
  return [...candidates].sort((a, b) => b.likeCount - a.likeCount).slice(0, limit);
}

/** Soft-delete (`status = 'removed'`). RLS permits authors, school moderators and admins. */
export async function deletePost(postId: string): Promise<void> {
  await requireUserId();
  const { data, error } = await supabase
    .from("posts")
    .update({ status: "removed" })
    .eq("id", postId)
    .select("id");
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) {
    throw new Error("You do not have permission to delete this gist.");
  }
}

export async function fetchPost(postId: string): Promise<Post | null> {
  const select = await selectForGroups();
  const supportsHiddenPosts = await supportsPostVisibility();
  let request = supabase
    .from("posts")
    .select(select)
    .eq("id", postId);
  if (supportsHiddenPosts) request = request.eq("is_hidden", false);
  const { data, error } = await request.maybeSingle<RawPost>();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const [post] = await hydrateLikes([data]);
  return post ?? null;
}

export interface CreatePostInput {
  content: string;
  schoolId: string | null;
  campusAnnouncementSchoolId?: string | null;
  campusAnnouncement?: boolean;
  /** Optional club/squad (requires migration-step9). */
  groupId?: string | null;
  files?: File[];
  videoDurations?: Array<number | null>;
  poll?: PollDraft | null;
}

interface PostSubmissionDiagnostics {
  requestId: string;
  phase: string;
  userId: string | null;
  requestedMediaCount: number;
  uploadedMediaCount: number;
}

interface VerifiedPostSession {
  accessToken: string;
  userId: string;
  email: string | undefined;
}

async function getVerifiedPostSession(expectedUserId?: string): Promise<VerifiedPostSession> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) {
    throw new Error("Could not read your sign-in session. Please try again or sign in again.");
  }
  let session = sessionData.session;
  if (!session) throw new Error("Your sign-in session has expired. Please sign in again.");

  if (session.expires_at && session.expires_at * 1000 <= Date.now() + 60_000) {
    const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
    if (refreshError || !refreshed.session) {
      throw new Error("Your sign-in session expired. Please sign in again before publishing.");
    }
    session = refreshed.session;
  }

  const { data: userData, error: userError } = await supabase.auth.getUser(session.access_token);
  if (userError || !userData.user) {
    throw new Error(
      typeof navigator !== "undefined" && navigator.onLine === false
        ? "You are offline. Reconnect and try publishing again."
        : "Could not verify your sign-in. Check your connection, then sign in again if needed.",
    );
  }
  if (expectedUserId && userData.user.id !== expectedUserId) {
    throw new Error("Your signed-in account changed during publishing. Please retry.");
  }
  return {
    accessToken: session.access_token,
    userId: userData.user.id,
    email: userData.user.email,
  };
}

export async function fetchPostCount(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from("posts")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("post_type", "public");
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function createPost(input: CreatePostInput): Promise<Post> {
  const requestId = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const diagnostics: PostSubmissionDiagnostics = {
    requestId,
    phase: "session_verification",
    userId: null,
    requestedMediaCount: input.files?.length ?? 0,
    uploadedMediaCount: 0,
  };
  try {
    return await createPostWithDiagnostics(input, diagnostics);
  } catch (error) {
    console.error("Gist submission failed.", {
      ...diagnostics,
      online: typeof navigator === "undefined" ? null : navigator.onLine,
      error,
    });
    throw error instanceof Error ? error : new Error("Gist submission failed. Please try again.");
  }
}

async function createPostWithDiagnostics(
  input: CreatePostInput,
  diagnostics: PostSubmissionDiagnostics,
): Promise<Post> {
  const identity = await getVerifiedPostSession();
  const userId = identity.userId;
  diagnostics.userId = userId;
  diagnostics.phase = "validate_post";
  if (!input.schoolId) {
    let hasGlobalAdminAccess = isUserGlobalAdmin(identity.email);
    if (!hasGlobalAdminAccess) {
      const { data: isGlobalAdmin, error: adminCheckError } = await supabase.rpc("is_global_admin", {});
      if (adminCheckError) {
        throw new Error("Could not verify admin permissions. Please try again.");
      }
      hasGlobalAdminAccess = isGlobalAdmin === true;
    }
    if (!hasGlobalAdminAccess) {
      throw new Error("Choose your school in your profile before publishing a gist.");
    }
  }
  const files = input.files ?? [];
  const content = input.content.trim();
  const pollQuestion = input.poll?.question.trim() ?? "";
  const pollOptions = input.poll?.options.map((option) => option.trim()) ?? [];
  const hasPoll = Boolean(input.poll);
  if (!content && files.length === 0 && !hasPoll) {
    throw new Error("Please add text, media, or a poll to publish.");
  }
  if (hasPoll && (
    pollQuestion.length < 1 ||
    pollQuestion.length > 160 ||
    pollOptions.length < 2 ||
    pollOptions.length > 6 ||
    pollOptions.some((option) => option.length < 1 || option.length > 80)
  )) {
    throw new Error("Add a poll question and 2–6 options (each up to 80 characters).");
  }
  if (content.length > 300) {
    throw new Error("Gist text must be 300 characters or fewer.");
  }
  const unsupportedFile = files.find((file) =>
    !file.type.startsWith("image/") && !isVideoFile(file)
  );
  if (unsupportedFile) {
    throw new Error("Upload failed. Please check your file size and format.");
  }
  const imageCount = files.filter((file) => file.type.startsWith("image/")).length;
  const videoCount = files.filter(isVideoFile).length;
  if (imageCount > 5 || videoCount > 3) {
    throw new Error("A gist can include up to 5 images and 3 videos.");
  }
  if (files.length > 1) {
    diagnostics.phase = "check_media_capabilities";
    if (!(await postMediaCapabilities()).available) {
      throw new Error("Multiple attachments need the profile_explore_and_post_media.sql migration.");
    }
  }
  diagnostics.phase = "media_upload";
  const media = await Promise.all(files.map((file) => uploadPostMedia(file)));
  diagnostics.uploadedMediaCount = media.length;
  diagnostics.phase = "session_refresh_before_submit";
  const freshSession = await getVerifiedPostSession(userId);

  diagnostics.phase = "api_request";
  let response: Response;
  try {
    response = await fetch("/api/posts", {
      method: "POST",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${freshSession.accessToken}`,
        "Content-Type": "application/json",
        "X-Request-Id": diagnostics.requestId,
      },
      body: JSON.stringify({
        content,
        schoolId: input.schoolId,
        groupId: input.groupId ?? null,
        campusAnnouncement: input.campusAnnouncement === true,
        campusAnnouncementSchoolId: input.campusAnnouncementSchoolId ?? null,
        poll: input.poll
          ? { question: pollQuestion, options: pollOptions }
          : null,
        media: media.map((item, index) => ({
          url: item.url,
          mediaType: item.mediaType,
          duration: item.duration ?? input.videoDurations?.[index] ?? null,
          thumbnailUrl: item.thumbnailUrl ?? null,
        })),
      }),
    });
  } catch {
    throw new Error(
      typeof navigator !== "undefined" && navigator.onLine === false
        ? "You are offline. Your draft is still open; reconnect and try publishing again."
        : `Could not reach GistMe to publish your gist. Check your connection and retry. Reference: ${diagnostics.requestId}.`,
    );
  }
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = result && typeof result === "object" && "error" in result &&
      typeof result.error === "string"
      ? result.error
      : "We couldn't publish your gist. Please try again.";
    const serverRequestId = result && typeof result === "object" && "requestId" in result &&
      typeof result.requestId === "string"
      ? result.requestId
      : diagnostics.requestId;
    if (response.status === 401) {
      throw new Error("Your sign-in expired before the gist could be published. Sign in again and retry.");
    }
    if (response.status >= 500) {
      throw new Error(`GistMe couldn't publish your gist right now. Your draft is still open; please retry. Reference: ${serverRequestId}.`);
    }
    throw new Error(message);
  }
  if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string") {
    throw new Error("The post service returned an invalid response.");
  }
  diagnostics.phase = "load_created_post";
  let post: Post | null;
  try {
    post = await fetchPost(result.id);
  } catch {
    throw new Error(`Your gist was published, but its details could not be refreshed yet. Check your feed shortly. Reference: ${diagnostics.requestId}.`);
  }
  if (!post) {
    throw new Error(`Your gist was published, but its details could not be refreshed yet. Check your feed shortly. Reference: ${diagnostics.requestId}.`);
  }
  if (media.length === 0) return post;
  return {
    ...post,
    mediaUrls: media.map((item) => item.url),
    mediaTypes: media.map((item) => item.mediaType),
    videoDurations: media.map((item, index) =>
      item.mediaType === "video" ? item.duration ?? input.videoDurations?.[index] ?? null : null
    ),
    videoThumbnailUrls: media.map((item) => item.thumbnailUrl ?? null),
    videoThumbnailUrl: media[0]!.thumbnailUrl ?? null,
    mediaType: media[0]!.mediaType,
    videoDurationSeconds: media[0]!.mediaType === "video"
      ? media[0]!.duration ?? input.videoDurations?.[0] ?? null
      : null,
  };
}

/** Toggles the viewer's like and returns the new liked state. */
export async function toggleLike(postId: string): Promise<boolean> {
  const userId = await requireUserId();
  const { data: existing, error: lookupError } = await supabase
    .from("likes")
    .select("id")
    .eq("post_id", postId)
    .eq("user_id", userId)
    .maybeSingle<{ id: string }>();
  if (lookupError) throw new Error(lookupError.message);

  if (existing) {
    const { error } = await supabase.from("likes").delete().eq("id", existing.id);
    if (error) throw new Error(error.message);
    return false;
  }
  const { data: createdLike, error } = await supabase
    .from("likes")
    .insert({ post_id: postId, user_id: userId })
    .select("id")
    .maybeSingle<{ id: string }>();
  if (error && error.code !== "23505") throw new Error(error.message);
  if (createdLike) void dispatchSmsNotification("like", "post", createdLike.id);
  return true;
}

export async function fetchLikedPosts(limit = 30): Promise<Post[]> {
  const userId = await requireUserId();
  const { data: likeRows, error: likeError } = await supabase
    .from("likes")
    .select("post_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (likeError) throw new Error(likeError.message);
  const ids = (likeRows ?? []).map((row: { post_id: string }) => row.post_id);
  if (ids.length === 0) return [];

  const select = await selectForGroups();
  const supportsHiddenPosts = await supportsPostVisibility();
  const { data, error } = await supabase
    .from("posts")
    .select(select)
    .in("id", ids)
    .eq("status", "active")
    .returns<RawPost[]>();
  const visibleRows = supportsHiddenPosts
    ? (data ?? []).filter((row) => row.is_hidden !== true)
    : data ?? [];
  if (error) throw new Error(error.message);
  const order = new Map(ids.map((id, index) => [id, index]));
  const sorted = [...visibleRows].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return hydrateLikes(sorted);
}

export async function fetchPostsByIds(ids: string[]): Promise<Post[]> {
  if (ids.length === 0) return [];
  const select = await selectForGroups();
  const { data, error } = await supabase
    .from("posts")
    .select(select)
    .in("id", ids)
    .eq("status", "active")
    .returns<RawPost[]>();
  if (error) throw new Error(error.message);
  const order = new Map(ids.map((id, index) => [id, index]));
  const ordered = [...(data ?? [])].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return hydrateLikes(ordered);
}

export async function permanentlyDeletePost(postId: string): Promise<void> {
  await requireUserId();
  const { error } = await supabase.from("posts").delete().eq("id", postId);
  if (error) throw new Error(error.message);
}

/* ───────────── Comments ───────────── */

const COMMENT_AUTHOR_SELECT = `id, user_id, parent_id, content, created_at,
  author:profiles(id, username, avatar_url, school_id, school:schools!school_id(name))`;
const COMMENT_VERIFICATION_AUTHOR_SELECT = `id, user_id, parent_id, content, created_at,
  author:profiles(id, username, avatar_url, school_id, is_verified, verified_title, verified_expires_at, is_admin, role, school:schools!school_id(name))`;

async function commentSelect(): Promise<string> {
  return (await supportsColumn("profiles", "is_verified"))
    ? COMMENT_VERIFICATION_AUTHOR_SELECT
    : COMMENT_AUTHOR_SELECT;
}

interface RawComment {
  id: string;
  post_id?: string;
  confession_id?: string;
  parent_id: string | null;
  user_id: string;
  content: string;
  created_at: string;
  author: {
    id: string;
    username: string;
    avatar_url: string | null;
    school_id: string | null;
    is_verified?: boolean | null;
    verified_title?: string | null;
    verified_expires_at?: string | null;
    is_admin?: boolean | null;
    role?: string | null;
    school: { name: string } | null;
  } | null;
}

interface RawCommentLike {
  comment_id: string;
  user_id: string;
}

function mapComment(
  row: RawComment,
  target: CommentThreadTarget,
  likes: RawCommentLike[],
  userId: string | null
): Comment {
  const commentLikes = likes.filter((like) => like.comment_id === row.id);
  return {
    id: row.id,
    threadType: target.type,
    threadId: target.id,
    parentId: row.parent_id,
    authorId: row.user_id,
    authorName: row.author?.username ?? "student",
    authorAvatar: row.author?.avatar_url ?? null,
    authorIsVerified: row.author?.is_verified === true,
    authorVerifiedTitle: row.author?.verified_title ?? null,
    authorVerifiedExpiresAt: row.author?.verified_expires_at ?? null,
    authorIsAdmin: row.author?.is_admin ?? false,
    authorRole: row.author?.role ?? null,
    authorSchoolId: row.author?.school_id ?? null,
    authorSchoolShort: row.author?.school ? shortNameOf(row.author.school.name) : null,
    content: row.content,
    createdAt: row.created_at,
    likesCount: commentLikes.length,
    likedByMe: Boolean(userId && commentLikes.some((like) => like.user_id === userId)),
  };
}

export async function fetchComments(target: CommentThreadTarget): Promise<Comment[]> {
  const authorSelect = await commentSelect();
  const result = target.type === "post"
    ? await supabase
        .from("comments")
        .select(`${authorSelect}, post_id`)
        .eq("post_id", target.id)
        .order("created_at", { ascending: true })
        .returns<RawComment[]>()
    : await supabase
        .from("confession_comments")
        .select(`${authorSelect}, confession_id`)
        .eq("confession_id", target.id)
        .order("created_at", { ascending: true })
        .returns<RawComment[]>();
  if (result.error) throw new Error(result.error.message);

  const rows = result.data ?? [];
  const ids = rows.map((row) => row.id);
  const [userId, likesResult] = await Promise.all([
    currentUserId(),
    ids.length === 0
      ? Promise.resolve({ data: [] as RawCommentLike[], error: null })
      : target.type === "post"
        ? supabase.from("comment_likes").select("comment_id, user_id").in("comment_id", ids).returns<RawCommentLike[]>()
        : supabase.from("confession_comment_likes").select("comment_id, user_id").in("comment_id", ids).returns<RawCommentLike[]>(),
  ]);
  if (likesResult.error) throw new Error(likesResult.error.message);
  const likes = likesResult.data ?? [];
  return rows.map((row) => mapComment(row, target, likes, userId));
}

export async function seedPostEngagement(
  postId: string,
  likesCount: number | null,
  commentsCount: number | null
): Promise<void> {
  const { error } = await supabase.rpc("admin_seed_engagement", {
    p_post_id: postId,
    p_likes_count: likesCount,
    p_comments_count: commentsCount,
  });
  if (error) throw new Error(error.message);
}

async function addSeedCounter(
  rpc: string,
  parameter: "p_post_id" | "p_confession_id" | "p_seed_profile_id",
  id: string,
  count: number
): Promise<number> {
  if (!Number.isSafeInteger(count) || count < 1 || count > 100000) {
    throw new Error("Enter a whole number between 1 and 100000.");
  }
  const { data, error } = await supabase.rpc(rpc, { [parameter]: id, p_count: count });
  if (error) throw new Error(error.message);
  return Number(data);
}

export const addSeedPostLikes = (postId: string, count: number) =>
  addSeedCounter("admin_add_seed_likes", "p_post_id", postId, count);
export const addSeedPostComments = (postId: string, count: number) =>
  addSeedCounter("admin_add_seed_comments", "p_post_id", postId, count);
export const addSeedPostViews = (postId: string, count: number) =>
  addSeedCounter("admin_increment_views", "p_post_id", postId, count);
export const addSeedConfessionLikes = (id: string, count: number) =>
  addSeedCounter("admin_add_seed_confession_likes", "p_confession_id", id, count);
export const addSeedConfessionComments = (id: string, count: number) =>
  addSeedCounter("admin_add_seed_confession_comments", "p_confession_id", id, count);
export const addSeedConfessionViews = (id: string, count: number) =>
  addSeedCounter("admin_increment_confession_views", "p_confession_id", id, count);
export const addSeedProfileFollowers = (id: string, count: number) =>
  addSeedCounter("admin_add_seed_followers", "p_seed_profile_id", id, count);

export async function addComment(
  target: CommentThreadTarget,
  content: string,
  parentId: string | null = null
): Promise<Comment> {
  const userId = await requireUserId();
  const values = {
    parent_id: parentId,
    user_id: userId,
    content: content.trim(),
  };
  if (target.type === "post") {
    const authorSelect = await commentSelect();
    const { data, error } = await supabase
      .from("comments")
      .insert({ ...values, post_id: target.id })
      .select(authorSelect)
      .single<RawComment>();
    if (error) throw new Error(error.message);
    void dispatchSmsNotification("reply", "comment", data.id);
    if (/@[\p{L}\p{N}_.-]{1,32}/u.test(values.content)) {
      void dispatchSmsNotification("mention", "comment", data.id);
    }
    return mapComment(data, target, [], userId);
  }
  const authorSelect = await commentSelect();
  const { data, error } = await supabase
    .from("confession_comments")
    .insert({ ...values, confession_id: target.id })
    .select(authorSelect)
    .single<RawComment>();
  if (error) throw new Error(error.message);
  void dispatchSmsNotification("reply", "confession_comment", data.id);
  if (/@[\p{L}\p{N}_.-]{1,32}/u.test(values.content)) {
    void dispatchSmsNotification("mention", "confession_comment", data.id);
  }
  return mapComment(data, target, [], userId);
}

export async function deleteComment(target: CommentThreadTarget, commentId: string): Promise<void> {
  const { error } = target.type === "post"
    ? await supabase.from("comments").delete().eq("id", commentId)
    : await supabase.from("confession_comments").delete().eq("id", commentId);
  if (error) throw new Error(error.message);
}

export async function toggleCommentLike(
  target: CommentThreadTarget,
  commentId: string,
  likedByMe: boolean
): Promise<void> {
  const userId = await requireUserId();
  const table = target.type === "post" ? "comment_likes" : "confession_comment_likes";
  const result = likedByMe
    ? await supabase.from(table).delete().eq("comment_id", commentId).eq("user_id", userId)
    : await supabase.from(table).upsert(
        { comment_id: commentId, user_id: userId },
        { onConflict: "comment_id,user_id" }
      );
  if (result.error) throw new Error(result.error.message);
}
