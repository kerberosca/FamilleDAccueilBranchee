export type UserRole = "ADMIN" | "FAMILY" | "RESOURCE";

export function getRoleFromAccessToken(accessToken: string | null): UserRole | null {
  const payload = getSessionInfo(accessToken);
  return payload && !payload.draftOnly && isUserRole(payload.role) ? payload.role : null;
}

export function getSessionInfo(accessToken: string | null) {
  if (!accessToken || typeof window === "undefined") return null;

  try {
    const payloadPart = accessToken.split(".")[1];
    if (!payloadPart) return null;
    const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    return JSON.parse(window.atob(padded)) as { sub?: string; role?: string; draftOnly?: boolean };
  } catch {
    return null;
  }
}

function isUserRole(role: string | undefined): role is UserRole {
  return role === "ADMIN" || role === "FAMILY" || role === "RESOURCE";
}
