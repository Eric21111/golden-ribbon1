import 'expo-sqlite/localStorage/install';

/**
 * What was typed on End Shift / Pending Remittance (cash, GCash, stock counts, the return choice) is kept on this device until the
 * remittance is saved, so leaving the page, the Android back button or the app closing never loses a count. One draft per
 * shift; drafts older than a few days are dropped. Nothing here is sent anywhere: the remittance itself is unchanged.
 */
const STORAGE_KEY = 'golden-ribbon-shift-close-drafts';
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

type Stored = Record<string, { savedAt: number; draft: unknown }>;

function readAll(): Stored {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Stored) {
  try {
    if (Object.keys(all).length === 0) globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // storage full or unavailable: the counts still work on screen, they are just not kept
  }
}

export function readCloseDraft<T>(shiftId: string): T | null {
  if (!shiftId) return null;
  const entry = readAll()[shiftId];
  return entry ? (entry.draft as T) : null;
}

export function saveCloseDraft(shiftId: string, draft: unknown) {
  if (!shiftId) return;
  const now = Date.now();
  const all = Object.fromEntries(Object.entries(readAll()).filter(([, entry]) => now - entry.savedAt < MAX_AGE_MS));
  all[shiftId] = { savedAt: now, draft };
  writeAll(all);
}

export function clearCloseDraft(shiftId: string | null | undefined) {
  if (!shiftId) return;
  const all = readAll();
  if (!(shiftId in all)) return;
  delete all[shiftId];
  writeAll(all);
}
