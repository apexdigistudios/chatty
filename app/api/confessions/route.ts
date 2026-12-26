import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { moderateConfessionText, type ConfessionModerationStatus } from "@/lib/moderation";
import { DEFAULT_CONFESSION_THEME_ID, isConfessionThemeId } from "@/lib/confession-themes";
import { CONFESSION_CATEGORIES, storedConfessionCategory } from "@/types/models";

export const runtime = "nodejs";

interface ConfessionSubmissionRow {
  id: string;
  school_id: string | null;
  category: string;
  content: string;
  created_at: string;
  published_at: string | null;
  moderation_status: ConfessionModerationStatus;
  bg_style: string | null;
}

async function confessionModerationEnabled(serviceClient: SupabaseClient): Promise<boolean> {
  const { data, error } = await serviceClient
    .from("app_settings")
    .select("confessions_require_review")
    .eq("id", 1)
    .maybeSingle<{ confessions_require_review: boolean }>();
  if (error && error.code !== "PGRST205" && error.code !== "42P01") {
    throw new Error(`Could not load confession moderation settings: ${error.message}`);
  }
  if (data) return data.confessions_require_review;
  return process.env.CONFESSION_MODERATION_ENABLED?.trim().toLowerCase() === "true";
}

function errorResponse(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function POST(request: Request): Promise<Response> {
  const accessToken = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return errorResponse("Please sign in to continue.", 401);

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Server-side confession publishing is not configured.");
    return errorResponse("Confession publishing is not available right now.", 500);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
  if (authError || !authData.user) return errorResponse("Please sign in to continue.", 401);

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const body: unknown = await request.json();
    if (
      typeof body !== "object" ||
      body === null ||
      !("content" in body) ||
      typeof body.content !== "string" ||
      body.content.trim().length < 1 ||
      body.content.trim().length > 300 ||
      !("category" in body) ||
      typeof body.category !== "string" ||
      (
        !CONFESSION_CATEGORIES.some((category) => category === body.category) &&
        body.category !== "School Secret"
      ) ||
      ("schoolId" in body && !(body.schoolId === null || isUuid(body.schoolId))) ||
      ("bgStyle" in body && !(body.bgStyle === null || isConfessionThemeId(body.bgStyle)))
    ) {
      return errorResponse("Your confession details are invalid.", 400);
    }
    const schoolId = "schoolId" in body && isUuid(body.schoolId) ? body.schoolId : null;
    const storedCategory = storedConfessionCategory(body.category);
    const bgStyle = "bgStyle" in body && isConfessionThemeId(body.bgStyle)
      ? body.bgStyle
      : DEFAULT_CONFESSION_THEME_ID;

    const { data: profile, error: profileError } = await serviceClient
      .from("profiles")
      .select("school_id, is_admin")
      .eq("id", authData.user.id)
      .maybeSingle<{ school_id: string | null; is_admin: boolean | null }>();
    if (profileError) throw new Error("Could not verify your account and school.");
    if (!profile) return errorResponse("Your profile could not be found.", 404);

    const { data: roles, error: rolesError } = await serviceClient
      .from("admin_roles")
      .select("role")
      .eq("user_id", authData.user.id)
      .in("role", ["global_admin"]);
    if (rolesError) throw new Error("Could not verify your account permissions.");
    const isAdmin = profile.is_admin === true || Boolean(roles?.length);
    if (!isAdmin && schoolId && profile.school_id !== schoolId) {
      return errorResponse("Confessions can only be submitted to your own school community.", 403);
    }

    let schoolName: string | null = null;
    if (schoolId) {
      const { data: school, error: schoolError } = await serviceClient
        .from("schools")
        .select("name")
        .eq("id", schoolId)
        .maybeSingle<{ name: string }>();
      if (schoolError) throw new Error("Could not verify the selected school.");
      if (!school) return errorResponse("The selected school could not be found.", 400);
      schoolName = school.name;
    }

    const moderationEnabled = await confessionModerationEnabled(serviceClient);
    if (!moderationEnabled) {
      const { data: confession, error: insertError } = await serviceClient.rpc("submit_confession_for_review", {
        p_author_id: authData.user.id,
        p_school_id: schoolId,
        p_category: storedCategory,
        p_content: body.content.trim(),
        p_publish_immediately: true,
        p_bg_style: bgStyle,
      })
        .single<ConfessionSubmissionRow>();
      if (insertError) {
        if (insertError.message.includes("rate limit")) {
          return errorResponse(insertError.message, 429);
        }
        if (insertError.message.includes("restricted")) {
          return errorResponse(insertError.message, 403);
        }
        if (insertError.code === "42501") return errorResponse("Confession publishing is not authorized.", 403);
        if (insertError.code === "22023") return errorResponse(insertError.message, 400);
        throw new Error("Could not publish your confession.");
      }

      return Response.json({
        confession,
        published: true,
        message: "Your confession is live.",
      }, { status: 201 });
    }

    // Reserve the submission while private first. This applies the atomic
    // database rate limit before spending an OpenAI moderation request.
    const { data: reservedConfession, error: submitError } = await serviceClient
      .rpc("submit_confession_for_review", {
        p_author_id: authData.user.id,
        p_school_id: schoolId,
        p_category: storedCategory,
        p_content: body.content.trim(),
        p_publish_immediately: false,
        p_bg_style: bgStyle,
      })
      .single<ConfessionSubmissionRow>();

    if (submitError) {
      if (submitError.message.includes("rate limit")) {
        return errorResponse(submitError.message, 429);
      }
      if (submitError.message.includes("restricted")) {
        return errorResponse(submitError.message, 403);
      }
      if (submitError.code === "42501") return errorResponse("Confession publishing is not authorized.", 403);
      if (submitError.code === "22023") return errorResponse(submitError.message, 400);
      throw new Error("Could not submit your confession for review.");
    }

    const decision = await moderateConfessionText(body.content.trim(), schoolName);
    const { error: finalizeError } = await serviceClient.rpc("finalize_confession_moderation", {
      p_confession_id: reservedConfession.id,
      p_moderation_status: decision.status === "APPROVED"
        ? "approved"
        : decision.status === "REJECTED"
          ? "rejected"
          : "pending",
      p_ai_categories: decision.categories,
      p_ai_scores: decision.scores,
      p_ai_flags: decision.flags,
      p_is_urgent_safeguarding: decision.isUrgentSafeguarding,
    });
    if (finalizeError) {
      console.error("Could not finalize confession moderation; submission remains private.", finalizeError.message);
      return errorResponse(
        "Your confession was saved privately for moderator review. Automated checks could not be finalized.",
        503
      );
    }

    const { data: confession, error: resultError } = await serviceClient
      .from("confessions")
      .select("id, school_id, category, content, created_at, published_at, moderation_status, bg_style")
      .eq("id", reservedConfession.id)
      .single<ConfessionSubmissionRow>();
    if (resultError) {
      console.error("Could not read the finalized confession result.", resultError.message);
      return errorResponse("Your confession was processed but its status could not be loaded. Please check your submissions.", 503);
    }

    return Response.json({
      confession,
      message: decision.status === "REJECTED" ? decision.rejectionMessage : undefined,
    }, { status: decision.status === "REJECTED" ? 422 : 201 });
  } catch (error) {
    console.error("Could not submit confession.", error);
    return errorResponse(error instanceof Error ? error.message : "Could not submit your confession.", 500);
  }
}
