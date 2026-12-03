import { createClient } from "@supabase/supabase-js";
import { shortNameOf } from "@/lib/media";
import { countOf } from "@/lib/supabase";
import type { School, SchoolType } from "@/types/models";

interface PublicSchoolRow {
  id: string;
  name: string;
  region: string;
  school_type: string | null;
  crest_url: string | null;
  creator_id: string | null;
  created_at: string;
  posts: unknown;
  member_count?: number;
}

const SCHOOL_SELECT =
  "id, name, region, school_type, crest_url:logo_url, creator_id, created_at, posts!posts_school_id_fkey(count)";

function publicSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Public Supabase configuration is missing.");

  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function mapPublicSchool(row: PublicSchoolRow): School {
  return {
    id: row.id,
    name: row.name,
    shortName: shortNameOf(row.name),
    region: row.region,
    schoolType: (row.school_type?.toLowerCase() as SchoolType | undefined) ?? "public",
    crestUrl: row.crest_url,
    creatorId: row.creator_id,
    createdAt: row.created_at,
    memberCount: row.member_count ?? 0,
    postCount: countOf(row.posts),
  };
}

async function attachMemberCounts(
  client: ReturnType<typeof publicSupabase>,
  rows: PublicSchoolRow[]
): Promise<PublicSchoolRow[]> {
  if (rows.length === 0) return rows;
  const { data, error } = await client.rpc("get_school_member_counts", {
    p_school_ids: rows.map((school) => school.id),
  });
  if (error) throw new Error(error.message);
  if (!Array.isArray(data)) throw new Error("School member counts returned an invalid response.");
  const counts = new Map<string, number>();
  for (const row of data) {
    if (
      !row ||
      typeof row.school_id !== "string" ||
      typeof row.member_count !== "number"
    ) {
      throw new Error("School member counts returned an invalid row.");
    }
    counts.set(row.school_id, row.member_count);
  }
  return rows.map((row) => ({ ...row, member_count: counts.get(row.id) ?? 0 }));
}

export async function fetchPublicSchool(id: string): Promise<School | null> {
  const client = publicSupabase();

  const { data, error } = await client
    .from("schools")
    .select(SCHOOL_SELECT)
    .eq("id", id)
    .maybeSingle<PublicSchoolRow>();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const [school] = await attachMemberCounts(client, [data]);
  return school ? mapPublicSchool(school) : null;
}

export async function fetchPublicSchools(): Promise<School[]> {
  const client = publicSupabase();

  const rows: PublicSchoolRow[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client
      .from("schools")
      .select(SCHOOL_SELECT)
      .order("name", { ascending: true })
      .range(from, from + pageSize - 1)
      .returns<PublicSchoolRow[]>();
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) {
      const schoolsWithCounts = await attachMemberCounts(client, rows);
      return schoolsWithCounts.map(mapPublicSchool);
    }
  }
}
