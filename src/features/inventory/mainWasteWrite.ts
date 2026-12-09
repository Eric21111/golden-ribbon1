import { isUncertainWriteError } from '@/lib/errors';
import { recordMainInventoryWaste, type MainInventoryWasteRequest } from '@/services/stockCorrectionService';
import { pendingWriteKey, usePendingWriteStore } from '@/stores/pendingWriteStore';

export type MainWasteResult =
  | { status: 'saved' }
  /** The server refused it: nothing was recorded, the saved request is forgotten. */
  | { status: 'rejected'; error: unknown }
  /** No answer: the saved request (same key) is kept for a retry, also after an app restart. */
  | { status: 'unconfirmed'; error: unknown };

/**
 * Sends one Main waste record safely. The request is saved on the device BEFORE it goes out (payload + key, for this manager
 * at this branch), so a request that is never answered (no connection, timeout, the app closed) can be retried unchanged later;
 * the server returns the record it already made for that key, so the waste is never recorded twice.
 */
export async function sendMainWaste(
  request: MainInventoryWasteRequest,
  scope: { userId: string; branchId: string },
  productName: string,
  send: (request: MainInventoryWasteRequest) => Promise<unknown> = recordMainInventoryWaste,
): Promise<MainWasteResult> {
  const key = pendingWriteKey({ kind: 'main-waste', ...scope, productId: request.p_product_id });
  const store = usePendingWriteStore.getState();
  if (scope.userId && scope.branchId) {
    store.save({ kind: 'main-waste', ...scope, request, productName, savedAt: new Date().toISOString() });
  }
  try {
    await send(request);
    usePendingWriteStore.getState().clear(key);
    return { status: 'saved' };
  } catch (error) {
    if (isUncertainWriteError(error)) return { status: 'unconfirmed', error };
    usePendingWriteStore.getState().clear(key);
    return { status: 'rejected', error };
  }
}
