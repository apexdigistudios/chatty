import { currentUserId, requireUserId, supabase } from "@/lib/supabase";
import { isBrowserOffline, readOfflineValue, writeOfflineValue } from "@/lib/offlineCache";
import { shortNameOf } from "@/lib/media";
import { dispatchSmsNotification } from "@/services/smsNotificationsService";

export interface FollowProfile {
  id: string;
  username: string;
  fullName: string | null;
  avatarUrl: string | null;
  schoolId: string | null;
  schoolName: string | null;
  schoolCrestUrl: string | null;
  isFollowing: boolean;
  isVerified?: boolean;
  verifiedTitle?: string | null;
  verifiedExpiresAt?: string | null;
  isAdmin?: boolean;
  role?: string | null;
}

interface FollowProfileRow {
  id: string;
  username: string;
  avatar_url: string | null;
  full_name?: string | null;
  is_verified?: boolean | null;
  verified_title?: string | null;
  verified_expires_at?: string | null;
  is_admin?: boolean | null;
  role?: string | null;
  school: FollowSchoolRow | FollowSchoolRow[] | null;
}

interface FollowSchoolRow {
  id: string;
  name: string;
  crest_url: string | null;
}

let followsTableUnavailable = false;
const EMPTY_FOLLOW_SUMMARY: FollowSummary = {
  followerCount: 0,
  followingCount: 0,
  isFollowing: false,
};

export interface FollowSummary {
  followerCount: number;
  followingCount: number;
  isFollowing: boolean;
}

export interface VerificationEligibility {
  followerCount: number;
  isAmbassador: boolean;
  isVerified: boolean;
}

export async function fetchVerificationEligibility(profileId: string): Promise<VerificationEligibility> {
  const [followers, profile] = await Promise.all([
    supabase
      .from("profile_follow_counts")
      .select("followers_count")
      .eq("profile_id", profileId)
      .maybeSingle<{ followers_count: number }>(),
    supabase
      .from("profiles")
      .select("is_ambassador, is_verified")
      .eq("id", profileId)
      .maybeSingle<{ is_ambassador: boolean; is_verified: boolean }>(),
  ]);
  if (followers.error) throw new Error(followers.error.message);
  if (profile.error) throw new Error(profile.error.message);
  if (!profile.data) throw new Error("Your profile could not be found.");

  return {
    followerCount: followers.data?.followers_count ?? 0,
    isAmbassador: profile.data.is_ambassador,
    isVerified: profile.data.is_verified,
  };
}

export async function fetchFollowProfiles(
  profileId: string,
  relation: "followers" | "following"
): Promise<FollowProfile[]> {
  const idColumn = relation === "followers" ? "follower_id" : "following_id";
  const filterColumn = relation === "followers" ? "following_id" : "follower_id";
  const { data: relations, error: relationError } = await supabase
    .from("follows")
    .select("follower_id, following_id")
    .eq(filterColumn, profileId)
    .order("created_at", { ascending: false });
  if (relationError) throw new Error(relationError.message);
  const ids = (relations ?? []).map((item) => item[idColumn]);
  if (ids.length === 0) return [];

  const viewerId = await currentUserId();
  const followingIds = new Set(viewerId ? await fetchFollowingIds(viewerId) : []);
  let { data, error } = await supabase
    .from("profiles")
    .select("id, username, full_name, avatar_url, is_verified, verified_title, verified_expires_at, is_admin, role, school:schools!school_id(id, name, crest_url)")
    .in("id", ids)
    .returns<FollowProfileRow[]>();
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    let fallback = await supabase
      .from("profiles")
      .select("id, username, full_name, avatar_url, school:schools!school_id(id, name, crest_url)")
      .in("id", ids)
      .returns<FollowProfileRow[]>();
    if (fallback.error && (fallback.error.code === "42703" || fallback.error.code === "PGRST204")) {
      fallback = await supabase
        .from("profiles")
        .select("id, username, avatar_url, school:schools!school_id(id, name, crest_url)")
        .in("id", ids)
        .returns<FollowProfileRow[]>();
    }
    data = fallback.data;
    error = fallback.error;
  }
  if (error) throw new Error(error.message);
  const profilesById = new Map((data ?? []).map((profile) => [profile.id, profile]));
  return ids.flatMap((id) => {
    const profile = profilesById.get(id);
    const school = Array.isArray(profile?.school) ? profile.school[0] ?? null : profile?.school ?? null;
    return profile
      ? [{
          id: profile.id,
          username: profile.username,
          fullName: profile.full_name ?? null,
          avatarUrl: profile.avatar_url,
          schoolId: school?.id ?? null,
          schoolName: school ? shortNameOf(school.name) : null,
          schoolCrestUrl: school?.crest_url ?? null,
          isFollowing: followingIds.has(profile.id),
          isVerified: profile.is_verified ?? false,
          verifiedTitle: profile.verified_title ?? null,
          verifiedExpiresAt: profile.verified_expires_at ?? null,
          isAdmin: profile.is_admin ?? false,
          role: profile.role ?? null,
        }]
      : [];
  });
}

export async function fetchFollowingIds(userId?: string | null): Promise<string[]> {
  const viewerId = userId === undefined ? await currentUserId() : userId;
  if (!viewerId || followsTableUnavailable) return [];
  const cacheKey = `following:${viewerId}`;
  if (isBrowserOffline()) return (await readOfflineValue<string[]>(cacheKey)) ?? [];

  const { data, error } = await supabase
    .from("follows")
    .select("following_id")
    .eq("follower_id", viewerId)
    .returns<Array<{ following_id: string }>>();
  if (error && (error.code === "42P01" || error.code === "PGRST205")) {
    followsTableUnavailable = true;
    console.warn("The follows table is not available; apply follows_and_personalized_feed.sql to enable followed feeds.");
    return [];
  }
  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((row) => row.following_id);
  try {
    await writeOfflineValue(cacheKey, ids);
  } catch (cacheError) {
    console.warn("Could not cache followed accounts for offline feed ranking.", cacheError);
  }
  return ids;
}

export async function fetchFollowSummary(
  profileId: string,
  viewerId?: string | null
): Promise<FollowSummary> {
  const currentId = viewerId === undefined ? await currentUserId() : viewerId;
  const [followers, following, relation] = await Promise.all([
    supabase.from("follows").select("id", { count: "exact", head: true }).eq("following_id", profileId),
    supabase.from("follows").select("id", { count: "exact", head: true }).eq("follower_id", profileId),
    currentId
      ? supabase
          .from("follows")
          .select("id")
          .eq("follower_id", currentId)
          .eq("following_id", profileId)
          .maybeSingle<{ id: string }>()
      : Promise.resolve({ data: null, error: null }),
  ]);
  for (const result of [followers, following, relation]) {
    if (result.error && (result.error.code === "42P01" || result.error.code === "PGRST205")) {
      followsTableUnavailable = true;
      console.warn("The follows table is not available; apply follows_and_personalized_feed.sql to enable follow profiles.");
      return EMPTY_FOLLOW_SUMMARY;
    }
    if (result.error) throw new Error(result.error.message);
  }
  return {
    followerCount: followers.count ?? 0,
    followingCount: following.count ?? 0,
    isFollowing: Boolean(relation.data),
  };
}

export async function followUser(profileId: string): Promise<void> {
  const followerId = await requireUserId();
  if (profileId === followerId) throw new Error("You cannot follow your own account.");
  const { data: follow, error } = await supabase
    .from("follows")
    .insert({ follower_id: followerId, following_id: profileId })
    .select("id")
    .maybeSingle<{ id: string }>();
  if (error && error.code !== "23505") throw new Error(error.message);
  if (follow) void dispatchSmsNotification("follow", "follow", follow.id);
  const ids = await fetchFollowingIds(followerId);
  if (!ids.includes(profileId)) {
    try {
      await writeOfflineValue(`following:${followerId}`, [...ids, profileId]);
    } catch (cacheError) {
      console.warn("Could not update the offline followed-account cache.", cacheError);
    }
  }
}

export async function unfollowUser(profileId: string): Promise<void> {
  const followerId = await requireUserId();
  const { error } = await supabase
    .from("follows")
    .delete()
    .eq("follower_id", followerId)
    .eq("following_id", profileId);
  if (error) throw new Error(error.message);
  const ids = await fetchFollowingIds(followerId);
  try {
    await writeOfflineValue(`following:${followerId}`, ids.filter((id) => id !== profileId));
  } catch (cacheError) {
    console.warn("Could not update the offline followed-account cache.", cacheError);
  }
}

export async function recordPostShare(postId: string): Promise<void> {
  const userId = await currentUserId();
  if (!userId) return;
  const { error } = await supabase.from("post_shares").insert({ post_id: postId, user_id: userId });
  if (error && error.code !== "23505") throw new Error(error.message);
}
