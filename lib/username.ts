function generatedEmailUsername(email: string | null | undefined): string {
  const localPart = email?.split("@")[0]?.toLowerCase() ?? "";
  const normalized = localPart.replace(/[^a-z0-9_]/g, "").slice(0, 24);
  return normalized.length >= 3 ? normalized : "student";
}

export function isCustomUsername(username: string | null | undefined, email?: string | null): boolean {
  const value = username?.trim() ?? "";
  if (value.length < 3 || value.length > 24) return false;

  const normalized = value.toLowerCase();
  const generated = generatedEmailUsername(email);
  if (normalized === generated) return false;
  if (/^student[0-9a-f]{6}(?:_[0-9a-f]{4})?$/.test(normalized)) return false;

  const collisionBase = generated.slice(0, 16);
  if (normalized.startsWith(`${collisionBase}_`) &&
    /^[a-z0-9_]+_[0-9a-f]{4}$/.test(normalized)) {
    return false;
  }

  return true;
}

export function isValidCustomUsername(username: string | null | undefined): boolean {
  const value = username?.trim() ?? "";
  return value.length >= 3 && value.length <= 24;
}
