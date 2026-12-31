import { Prisma } from "@prisma/client";

export const DAY_MS = 86_400_000;
export const SIMULATED_EMAIL = "Courriel simulé par la configuration locale";

// Le rôle affiché peut changer sur un compte mixte. Chaque profil garde son propre parcours.
export const eligibleUser: Prisma.UserWhereInput = {
  status: "ACTIVE",
  role: { not: "ADMIN" },
  emailVerifiedAt: { not: null },
  resourceProfile: { isNot: { isInternalTest: true } },
  familyProfile: { isNot: { isInternalTest: true } }
};

export function familyNeedsInvitation(profile: { needsTags: string[]; availability: unknown }) {
  if (profile.needsTags.some((tag) => tag.trim())) return false;
  let value = profile.availability;
  if (typeof value === "string") {
    if (!value.trim()) return true;
    try {
      value = JSON.parse(value);
    } catch {
      // Une ancienne disponibilité en texte libre constitue aussi une indication.
      return false;
    }
  }
  if (!value) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value !== "object") return !value;
  const slots = value as Record<string, unknown>;
  return !(
    (slots.weekdays ?? slots.weekday ?? slots.semaine) ||
    (slots.evenings ?? slots.evening ?? slots.soir) ||
    (slots.weekends ?? slots.weekend ?? slots.finSemaine) ||
    (slots.urgent ?? slots.emergency ?? slots.urgence)
  );
}
