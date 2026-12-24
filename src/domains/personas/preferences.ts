/** Presentation preferences only. Never use these values to grant access. */
export const PERSONA_PREFERENCE_VERSION = 1;
export const PERSONA_STORAGE_KEY = "terroir.presentation.v1";
export const PERSONA_MODES = ["service", "collector", "discovery"] as const;
export type PersonaMode = (typeof PERSONA_MODES)[number];
export type ServiceRole = "owner" | "server" | "sommelier";
export const PERSONA_GOALS = {
  service: ["find", "pour", "reconcile"],
  collector: ["browse", "cellar", "compare"],
  discovery: ["pairing", "occasion", "explore"],
} as const;
export type PersonaGoal = (typeof PERSONA_GOALS)[PersonaMode][number];
export type PersonaPreference = {
  version: typeof PERSONA_PREFERENCE_VERSION;
  mode: PersonaMode;
  goal: PersonaGoal;
  serviceRole?: ServiceRole;
};

/** Each experience in the person's own words. */
export const MODE_CONTENT: Record<PersonaMode, { onboarding: string }> = {
  service: { onboarding: "I work with wine" },
  collector: { onboarding: "I keep a collection" },
  discovery: { onboarding: "I want a good bottle" },
};

export function defaultPreference(mode: PersonaMode): PersonaPreference {
  return { version: PERSONA_PREFERENCE_VERSION, mode, goal: PERSONA_GOALS[mode][0], ...(mode === "service" ? { serviceRole: "server" as const } : {}) };
}

export function parsePreference(value: unknown): PersonaPreference | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some((key) => !["version", "mode", "goal", "serviceRole"].includes(key))) return null;
  if (item.version !== PERSONA_PREFERENCE_VERSION || !PERSONA_MODES.includes(item.mode as PersonaMode)) return null;
  const mode = item.mode as PersonaMode;
  if (!(PERSONA_GOALS[mode] as readonly unknown[]).includes(item.goal)) return null;
  if (mode === "service" && !["owner", "server", "sommelier"].includes(item.serviceRole as string)) return null;
  if (mode !== "service" && item.serviceRole !== undefined) return null;
  return { version: PERSONA_PREFERENCE_VERSION, mode, goal: item.goal as PersonaGoal, ...(mode === "service" ? { serviceRole: item.serviceRole as ServiceRole } : {}) };
}

type PreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readPreference(storage: PreferenceStorage): PersonaPreference | null {
  try {
    const raw = storage.getItem(PERSONA_STORAGE_KEY);
    return raw ? parsePreference(JSON.parse(raw)) : null;
  } catch { return null; }
}

export function savePreference(storage: PreferenceStorage, preference: PersonaPreference): boolean {
  const checked = parsePreference(preference);
  if (!checked) return false;
  try { storage.setItem(PERSONA_STORAGE_KEY, JSON.stringify(checked)); return true; }
  catch { return false; }
}

export function clearPreference(storage: PreferenceStorage): boolean {
  try { storage.removeItem(PERSONA_STORAGE_KEY); return true; }
  catch { return false; }
}
