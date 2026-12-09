import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { UnconfirmedChangeCard } from '@/components/dashboard/UnconfirmedChangeCard';
import { useAuth } from '@/features/auth/AuthProvider';
import { sendMainWaste } from '@/features/inventory/mainWasteWrite';
import { alertNotice, confirmAction } from '@/lib/confirmAction';
import { getInventoryErrorMessage } from '@/lib/errors';
import { formatLiveStock } from '@/lib/format';
import { showToast } from '@/lib/toast';
import { pendingMainWastesFor, pendingWriteKey, usePendingWriteStore } from '@/stores/pendingWriteStore';

/**
 * Main waste records that were sent but never confirmed (also from before an app restart), for the signed-in manager at their
 * branch only. Check / Retry sends the saved request unchanged (same key: never recorded twice); Discard is for after checking
 * the stock history.
 */
export function PendingMainWasteCards() {
  const { profile } = useAuth();
  const client = useQueryClient();
  const scope = { userId: profile?.id ?? '', branchId: profile?.branch_id ?? '' };
  const entries = usePendingWriteStore((state) => state.entries);
  const pending = scope.userId && scope.branchId ? pendingMainWastesFor(entries, scope) : [];
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (pending.length === 0) return null;

  return (
    <View style={styles.list}>
      {pending.map((entry) => {
        const key = pendingWriteKey({ kind: 'main-waste', ...scope, productId: entry.request.p_product_id });
        const retry = async () => {
          if (busyKey) return;
          setBusyKey(key);
          const result = await sendMainWaste(entry.request, scope, entry.productName);
          setBusyKey(null);
          if (result.status === 'saved') {
            setErrors(({ [key]: _done, ...rest }) => rest);
            showToast(`Waste recorded · ${entry.productName}`);
            void client.invalidateQueries({ queryKey: ['inventory'] });
            void client.invalidateQueries({ queryKey: ['inventory-movements'] });
            return;
          }
          if (result.status === 'rejected') {
            setErrors(({ [key]: _done, ...rest }) => rest);
            alertNotice('Waste not recorded', getInventoryErrorMessage(result.error), 'danger');
            return;
          }
          setErrors((current) => ({ ...current, [key]: "Couldn't confirm. Check your connection and try again." }));
        };
        const discard = () =>
          confirmAction(
            'Discard this waste?',
            'Only discard it after checking the stock history. If it was recorded, recording it again would take the stock twice.',
            () => usePendingWriteStore.getState().clear(key),
            { cancel: 'Keep', confirm: 'Discard', tone: 'danger' },
          );
        return (
          <UnconfirmedChangeCard
            key={key}
            title="Unconfirmed waste"
            detail={`${entry.productName} · ${formatLiveStock(entry.request.p_quantity)} · ${entry.request.p_reason}`}
            error={errors[key] ?? null}
            busy={busyKey === key}
            onRetry={() => void retry()}
            onDiscard={discard}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 10, marginBottom: 12 },
});
