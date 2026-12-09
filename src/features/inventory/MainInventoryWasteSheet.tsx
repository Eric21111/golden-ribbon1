import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';

import { FormField } from '@/components/FormField';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerBottomSheet } from '@/components/dashboard/ManagerBottomSheet';
import { managerColors } from '@/components/dashboard/theme';
import { confirmAction } from '@/lib/confirmAction';
import { useAuth } from '@/features/auth/AuthProvider';
import { sendMainWaste } from '@/features/inventory/mainWasteWrite';
import { getInventoryErrorMessage } from '@/lib/errors';
import { formatLiveStock, makeIdempotencyKey, PIECE_QUANTITY_MAX_LENGTH } from '@/lib/format';
import {
  acceptsPieceOpsQuantityText,
  formatHalfStepDisplay,
  isValidPieceOpsQuantity,
  nudgePieceOpsQuantity,
} from '@/lib/halfStepQuantity';
import { stockUnit } from '@/lib/stockUnits';
import { showToast } from '@/lib/toast';
import { DISCARD_DIALOG } from '@/features/products/wizardGuards';
import type { MainInventoryWasteRequest } from '@/services/stockCorrectionService';
import { pendingWriteKey, usePendingWriteStore } from '@/stores/pendingWriteStore';

export const MAIN_WASTE_UNCONFIRMED_MESSAGE = "Couldn't confirm the waste. Retry sends the same record, never a second one.";
import type { InventoryItem } from '@/types/models';

const wasteReasons = ['Spoiled', 'Expired', 'Damaged', 'Spilled', 'Other'];

export function MainInventoryWasteSheet({
  item,
  onClose,
}: {
  item: InventoryItem | null;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [quantity, setQuantity] = useState('');
  const [reasonChoice, setReasonChoice] = useState('');
  const [reason, setReason] = useState('');
  const [choosingReason, setChoosingReason] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  // A waste of this product whose result is not known (no answer, or the app closed). It is kept on the device for this manager
  // at this branch; Retry sends it exactly as it was (same key), and the server returns the record it already made.
  const { profile } = useAuth();
  const scope = { userId: profile?.id ?? '', branchId: profile?.branch_id ?? '' };
  const entries = usePendingWriteStore((state) => state.entries);
  const stored = item ? entries[pendingWriteKey({ kind: 'main-waste', ...scope, productId: item.product.id })] : undefined;
  const pending = stored?.kind === 'main-waste' && stored.userId === scope.userId && stored.branchId === scope.branchId ? stored.request : null;
  const unconfirmed = pending != null;

  const onHand = Number(item?.quantity_on_hand ?? 0);
  const parsed = Number(quantity);
  const amount =
    quantity !== '' &&
    !quantity.endsWith('.') &&
    isValidPieceOpsQuantity(parsed, { stockUnitCode: item?.product.stock_unit_code })
      ? parsed
      : 0;
  const after = onHand - amount;
  const unit = stockUnit(item?.product.stock_unit_code)?.plural ?? 'pcs';
  const finalReason = reasonChoice === 'Other' ? reason.trim() : reasonChoice;

  function resetAndClose() {
    if (sending.current) return;
    setQuantity('');
    setReasonChoice('');
    setReason('');
    setChoosingReason(false);
    setError('');
    onClose();
  }

  // Close (X, backdrop, Android back, Cancel): typed input is not lost without asking. An unconfirmed waste is kept on the
  // device and offered again on Main Inventory, so closing loses nothing.
  function requestClose() {
    if (sending.current) return;
    if (!unconfirmed && (quantity.trim() !== '' || reasonChoice !== '')) {
      confirmAction(DISCARD_DIALOG.title, DISCARD_DIALOG.message, resetAndClose, {
        cancel: DISCARD_DIALOG.cancel,
        confirm: DISCARD_DIALOG.confirm,
        tone: 'danger',
      });
      return;
    }
    resetAndClose();
  }

  async function submit() {
    if (sending.current || !item) return;
    if (!pending && (!amount || after < 0 || !finalReason)) return;
    const request: MainInventoryWasteRequest = pending ?? {
      p_product_id: item.product.id,
      p_quantity: amount,
      p_expected_on_hand: onHand,
      p_reason: finalReason,
      p_key: makeIdempotencyKey('main-waste'),
    };
    sending.current = true;
    setBusy(true);
    setError('');
    const result = await sendMainWaste(request, scope, item.product.name);
    if (result.status === 'saved') {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['inventory'] }),
        client.invalidateQueries({ queryKey: ['inventory-movements'] }),
        client.invalidateQueries({ queryKey: ['reports'] }),
      ]);
      sending.current = false;
      setBusy(false);
      showToast(`Waste recorded · ${item.product.name}`);
      resetAndClose();
      return;
    }
    setError(result.status === 'unconfirmed' ? MAIN_WASTE_UNCONFIRMED_MESSAGE : getInventoryErrorMessage(result.error));
    sending.current = false;
    setBusy(false);
    if (['40001', '42501', '55000', '22023'].includes((result.error as { code?: string } | null)?.code ?? '')) {
      void client.invalidateQueries({ queryKey: ['inventory'] });
    }
  }

  return (
    <ManagerBottomSheet
      visible={item != null}
      title={item ? `Waste · ${item.product.name}` : 'Add to waste'}
      onClose={requestClose}
      scroll
    >
      {item ? (
        <View style={styles.wrap}>
          <Text style={styles.meta}>
            On hand at Main: {formatLiveStock(onHand, undefined, item.product.stock_unit_code)}
          </Text>
          {pending ? (
            <Text style={styles.pendingNote}>
              {`Waiting for confirmation: ${formatLiveStock(pending.p_quantity, undefined, item.product.stock_unit_code)} · ${pending.p_reason}`}
            </Text>
          ) : null}
          <View style={styles.stepper}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Decrease quantity"
              disabled={amount === 0 || busy || unconfirmed}
              style={styles.stepBtn}
              onPress={() =>
                setQuantity(
                  formatHalfStepDisplay(
                    nudgePieceOpsQuantity(amount, -1, item.product.stock_unit_code, 0, onHand),
                  ),
                )
              }
            >
              <Text style={styles.stepText}>−</Text>
            </Pressable>
            <View style={styles.field}>
              <FormField
                label="Quantity to waste"
                value={quantity}
                onChangeText={(value) => {
                  if (acceptsPieceOpsQuantityText(value, item.product.stock_unit_code)) setQuantity(value);
                }}
                keyboardType="decimal-pad"
                maxLength={PIECE_QUANTITY_MAX_LENGTH}
                editable={!unconfirmed && !busy}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Increase quantity"
              disabled={amount >= Math.min(onHand, 999999) || busy || unconfirmed}
              style={styles.stepBtn}
              onPress={() =>
                setQuantity(
                  formatHalfStepDisplay(
                    nudgePieceOpsQuantity(amount, 1, item.product.stock_unit_code, 0, onHand),
                  ),
                )
              }
            >
              <Text style={styles.stepText}>+</Text>
            </Pressable>
          </View>

          <Text style={styles.label}>Reason for waste</Text>
          <ManagerActionButton
            variant="secondary"
            label={reasonChoice || 'Select a reason'}
            disabled={busy || unconfirmed}
            onPress={() => setChoosingReason(!choosingReason)}
          />
          {choosingReason
            ? wasteReasons.map((choice) => (
                <ManagerActionButton
                  key={choice}
                  variant="secondary"
                  label={choice}
                  onPress={() => {
                    setReasonChoice(choice);
                    setReason(choice === 'Other' ? '' : choice);
                    setChoosingReason(false);
                  }}
                />
              ))
            : null}
          {reasonChoice === 'Other' ? (
            <FormField
              label="Enter your reason"
              value={reason}
              onChangeText={setReason}
              maxLength={300}
              editable={!unconfirmed && !busy}
            />
          ) : null}

          <Text style={[styles.meta, after < 0 && styles.danger]}>
            {after < 0
              ? 'Waste exceeds Main stock on hand.'
              : `On hand after waste: ${after} ${unit}`}
          </Text>

          <ManagerActionButton
            label={unconfirmed ? 'Retry' : 'Record waste'}
            variant="destructive"
            // a retry is sent exactly as before, whatever the stock shows now
            disabled={!unconfirmed && (choosingReason || !amount || after < 0 || !finalReason)}
            loading={busy}
            onPress={() => void submit()}
          />
          <ManagerActionButton label="Cancel" variant="secondary" disabled={busy} onPress={requestClose} />
          {error || unconfirmed ? (
            <Text accessibilityRole="alert" style={styles.danger}>
              {error || MAIN_WASTE_UNCONFIRMED_MESSAGE}
            </Text>
          ) : null}
        </View>
      ) : null}
    </ManagerBottomSheet>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 14, paddingBottom: 8 },
  meta: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 18 },
  label: { color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepBtn: { padding: 12 },
  stepText: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 20 },
  field: { flex: 1 },
  danger: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 13 },
  pendingNote: { color: '#B45309', fontFamily: 'Inter_600SemiBold', fontSize: 13, lineHeight: 18 },
});
