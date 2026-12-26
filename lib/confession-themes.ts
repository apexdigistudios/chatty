export const CONFESSION_THEMES = [
  {
    id: "solid-black",
    label: "Minimal black",
    background: "#09090b",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
  {
    id: "solid-paper",
    label: "Minimal white",
    background: "#ffffff",
    textColor: "#18181b",
    badgeStyle: "bg-zinc-900/10 text-zinc-900 ring-zinc-900/15",
  },
  {
    id: "grad-purple",
    label: "Purple glow",
    background: "linear-gradient(140deg, #7c3aed 0%, #4c1d95 52%, #312e81 100%)",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
  {
    id: "grad-indigo",
    label: "Indigo",
    background: "linear-gradient(145deg, #4338ca 0%, #312e81 55%, #1e1b4b 100%)",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
  {
    id: "solid-sunshine",
    label: "Sunshine",
    background: "linear-gradient(145deg, #fde047 0%, #facc15 100%)",
    textColor: "#18181b",
    badgeStyle: "bg-zinc-950/10 text-zinc-950 ring-zinc-950/15",
  },
  {
    id: "tpl-sunset",
    label: "Warm sunset",
    background: "linear-gradient(145deg, #be123c 0%, #c2410c 52%, #431407 100%)",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
  {
    id: "grad-midnight",
    label: "Midnight blue",
    background: "linear-gradient(145deg, #0f172a 0%, #1e3a8a 62%, #172554 100%)",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
  {
    id: "grad-emerald",
    label: "Evergreen",
    background: "linear-gradient(145deg, #047857 0%, #064e3b 55%, #022c22 100%)",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
  {
    id: "grad-rose",
    label: "Rose",
    background: "linear-gradient(145deg, #e11d48 0%, #881337 58%, #4c0519 100%)",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
  {
    id: "tpl-aurora",
    label: "Aurora",
    background: "radial-gradient(ellipse at 15% 15%, rgba(8, 145, 178, .75), transparent 45%), radial-gradient(ellipse at 85% 85%, rgba(88, 28, 135, .85), transparent 50%), linear-gradient(145deg, #111827, #172554)",
    textColor: "#ffffff",
    badgeStyle: "bg-white/15 text-white ring-white/25",
  },
] as const;

export type ConfessionThemeId = (typeof CONFESSION_THEMES)[number]["id"];
export type ConfessionTheme = (typeof CONFESSION_THEMES)[number];

export const DEFAULT_CONFESSION_THEME_ID: ConfessionThemeId = "grad-purple";

export function isConfessionThemeId(value: unknown): value is ConfessionThemeId {
  return typeof value === "string" && CONFESSION_THEMES.some((theme) => theme.id === value);
}

export function getConfessionTheme(value: string | null | undefined): ConfessionTheme {
  return CONFESSION_THEMES.find((theme) => theme.id === value) ??
    CONFESSION_THEMES.find((theme) => theme.id === DEFAULT_CONFESSION_THEME_ID)!;
}

export function getConfessionTypography(content: string): { fontSize: string; padding: string } {
  if (content.length <= 70) return { fontSize: "clamp(1.6rem, 7vw, 2.5rem)", padding: "2rem" };
  if (content.length <= 160) return { fontSize: "clamp(1.35rem, 5.5vw, 2rem)", padding: "1.75rem" };
  if (content.length <= 240) return { fontSize: "clamp(1.2rem, 4.5vw, 1.65rem)", padding: "1.4rem" };
  return { fontSize: "clamp(1.05rem, 4vw, 1.4rem)", padding: "1.1rem" };
}
