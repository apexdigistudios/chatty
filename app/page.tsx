import { HomePage } from "@/views/HomePage";
import { fetchHomePublicConfessions, fetchPublicPosts } from "@/lib/publicContent.server";

export const dynamic = "force-dynamic";

async function preloadHomeConfessions() {
  try {
    return await fetchHomePublicConfessions(15);
  } catch (error) {
    console.error("Could not preload public confessions for the home feed.", error);
    return [];
  }
}

export default async function HomeRoute() {
  const [postsResult, confessionsResult] = await Promise.allSettled([
    fetchPublicPosts({ limit: 10 }),
    preloadHomeConfessions(),
  ]);
  if (postsResult.status === "rejected") console.error("Could not preload the public home feed.", postsResult.reason);

  return (
    <HomePage
      initialPosts={postsResult.status === "fulfilled" ? postsResult.value : null}
      initialConfessions={confessionsResult.status === "fulfilled" ? confessionsResult.value : null}
      initialPostsError={postsResult.status === "rejected" ? "Public gists could not be loaded right now." : null}
      initialConfessionsError={confessionsResult.status === "rejected" ? "Approved confessions could not be loaded right now." : null}
    />
  );
}
