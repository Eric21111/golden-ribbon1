/**
 * Opening stock has no idempotency key on the server (initialize_main_branch_inventory): sending the same opening stock again
 * after it was saved ADDS it a second time (as an adjustment). So an unanswered save is never simply retried. Instead the app
 * compares Main's on-hand now with what it was right before the save:
 *   - every product went up by exactly what was entered  -> it was saved (finish as a success)
 *   - nothing moved                                      -> it was not saved (it is safe to confirm again)
 *   - anything else (another change in the meantime)     -> unclear: the manager checks Main Inventory first
 */
export type OpeningSnapshot = { productId: string; name: string; before: number; quantity: number };

export type OpeningCheckResult = 'saved' | 'not_saved' | 'unclear';

const EPSILON = 1e-6;

export function classifyOpeningResult(
  snapshot: OpeningSnapshot[],
  onHandNow: ReadonlyMap<string, number>,
): OpeningCheckResult {
  if (snapshot.length === 0) return 'unclear';
  let applied = 0;
  let unchanged = 0;
  for (const item of snapshot) {
    const now = onHandNow.get(item.productId);
    if (now === undefined) return 'unclear';
    const delta = now - item.before;
    if (Math.abs(delta - item.quantity) < EPSILON) applied++;
    else if (Math.abs(delta) < EPSILON) unchanged++;
    else return 'unclear';
  }
  if (applied === snapshot.length) return 'saved';
  if (unchanged === snapshot.length) return 'not_saved';
  // some went up and some did not: one request is all or nothing, so something else changed the stock
  return 'unclear';
}
