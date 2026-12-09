import Ionicons from '@react-native-vector-icons/ionicons';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { FilterDropdown } from '@/components/FilterDropdown';
import { ActionButtonRow } from '@/components/dashboard/ActionButtonRow';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerBottomSheet } from '@/components/dashboard/ManagerBottomSheet';
import { managerColors } from '@/components/dashboard/theme';
import { useAuth } from '@/features/auth/AuthProvider';
import { DISCARD_DIALOG } from '@/features/products/wizardGuards';
import { confirmAction } from '@/lib/confirmAction';
import { getErrorMessage, isUncertainWriteError } from '@/lib/errors';
import { formatMoney } from '@/lib/format';
import { showToast } from '@/lib/toast';
import { voidCashierSaleItem, type SaleItem } from '@/services/saleService';

const reasons = ['Wrong item', 'Wrong quantity', 'Duplicate entry', 'Customer changed order', 'Order cancelled', 'Other'];
const reasonOptions = [{ label: 'Select a reason', value: '' }, ...reasons.map((reason) => ({ label: reason, value: reason }))];

/** Whole sale quantities only. The preview and Review void both use this check. */
export function acceptedVoidQuantity(quantity: string, sold: number): number | null {
  if (!/^\d+$/.test(quantity)) return null;
  const count = Number(quantity);
  if (!(count > 0 && count <= sold)) return null;
  return count;
}

/**
 * "Void item" at the end of a receipt line: a small red icon button that opens a bottom sheet (item, quantity stepper, reason, Cancel | Review void),
 * so the receipt itself stays clean. The checks, the confirmation and the voidCashierSaleItem call are exactly as before.
 */
const GENERIC_ERROR = 'Something went wrong. Please try again.';

/** What a failed void says: an unanswered request may still have gone through, a definite refusal did not change anything. */
export function voidErrorMessage(cause: unknown): string {
  if (isUncertainWriteError(cause)) {
    return "Couldn't confirm the void. Check the receipt: if the item is still there, try again.";
  }
  const mapped = getErrorMessage(cause);
  return mapped === GENERIC_ERROR ? 'The item was not voided. Refresh the receipt and try again.' : mapped;
}

export function ItemVoidForm({ item, name, cashierId }: { item: SaleItem; name: string; cashierId: string }) {
  const { profile } = useAuth();
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [quantity, setQuantity] = useState('1');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  if (profile?.role !== 'cashier' || profile.id !== cashierId) return null;
  const typed = Number(quantity);
  const count = acceptedVoidQuantity(quantity, item.quantity);
  const valid = count != null && !!reason && (reason !== 'Other' || !!note.trim());
  const close = () => {
    if (pending) return;
    setEditing(false);
    setError('');
  };
  // X, backdrop, Android back and Cancel: ask before a chosen reason or quantity is lost
  const requestClose = () => {
    if (pending) return;
    if (reason !== '' || note.trim() !== '' || quantity !== '1') {
      confirmAction(DISCARD_DIALOG.title, DISCARD_DIALOG.message, close, {
        cancel: DISCARD_DIALOG.cancel,
        confirm: DISCARD_DIALOG.confirm,
        tone: 'danger',
      });
      return;
    }
    close();
  };
  async function submit(count: number) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError('');
    try {
      await voidCashierSaleItem(item, count, reason, reason === 'Other' ? note.trim() : '');
      setEditing(false);
      showToast(`Voided ${count} × ${name}`);
    } catch (cause) {
      // never the raw server text. The void carries the quantity it expects, so a void that did go through is refused on
      // retry instead of being applied twice; the receipt is refreshed below either way.
      setError(voidErrorMessage(cause));
    } finally {
      await client.invalidateQueries();
      locked.current = false;
      setPending(false);
    }
  }
  // The red button is always solid; pressing it with something missing says what, instead of a faded button that explains nothing.
  const review = () => {
    const accepted = acceptedVoidQuantity(quantity, item.quantity);
    if (accepted == null) {
      setError(`Enter a quantity from 1 to ${item.quantity}.`);
      return;
    }
    if (!reason) {
      setError('Select a reason.');
      return;
    }
    if (reason === 'Other' && !note.trim()) {
      setError('Enter the reason.');
      return;
    }
    setError('');
    confirmAction(
      'Void this item?', `${accepted} × ${name}
Deduct ${formatMoney(item.unit_price * accepted)} from this sale and restore its stock.
Reason: ${reason === 'Other' ? note : reason}`,
      () => void submit(accepted), { confirm: 'Confirm void', tone: 'danger' }
    );
  };
  const step = (delta: number) => {
    const current = Number.isFinite(typed) && typed > 0 ? typed : 1;
    setQuantity(String(Math.min(item.quantity, Math.max(1, current + delta))));
  };
  const atMin = pending || typed <= 1;
  const atMax = pending || typed >= item.quantity;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Void item: ${name}`}
        onPress={() => setEditing(true)}
        hitSlop={6}
        style={({ pressed }) => [styles.voidButton, pressed && styles.pressed]}
      >
        <Ionicons name="arrow-undo-outline" size={18} color="#B91C1C" />
      </Pressable>

      <ManagerBottomSheet visible={editing} title="Void item" onClose={requestClose} scroll>
        <View style={styles.sheet}>
          <View style={styles.itemCard}>
            <Text style={styles.itemName}>{name}</Text>
            <Text style={styles.itemMeta}>
              {item.quantity} × {formatMoney(item.unit_price)} · {formatMoney(item.subtotal)}
            </Text>
          </View>

          <View style={styles.field}>
            <View style={styles.labelRow}>
              <Text style={styles.label}>Quantity to void</Text>
              <Text style={styles.help}>Max {item.quantity}</Text>
            </View>
            <View style={styles.stepper}>
              <Pressable accessibilityRole="button" accessibilityLabel="Decrease quantity to void" disabled={atMin} onPress={() => { setError(''); step(-1); }} style={({ pressed }) => [styles.stepButton, atMin && styles.stepOff, pressed && styles.pressed]}>
                <Text style={styles.stepSymbol}>−</Text>
              </Pressable>
              <TextInput accessibilityLabel="Quantity to void" keyboardType="number-pad" value={quantity} onChangeText={(value) => { setError(''); setQuantity(value); }} editable={!pending} maxLength={6} selectTextOnFocus style={styles.qtyInput} />
              <Pressable accessibilityRole="button" accessibilityLabel="Increase quantity to void" disabled={atMax} onPress={() => { setError(''); step(1); }} style={({ pressed }) => [styles.stepButton, atMax && styles.stepOff, pressed && styles.pressed]}>
                <Text style={styles.stepSymbol}>+</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>Reason</Text>
            <FilterDropdown label="Reason for void" options={reasonOptions} value={reason} onChange={(value) => { setError(''); setReason(value); }} />
          </View>
          {reason === 'Other' ? (
            <TextInput placeholder="Enter the reason" placeholderTextColor={managerColors.subtext} accessibilityLabel="Other reason" value={note} onChangeText={(value) => { setError(''); setNote(value); }} editable={!pending} maxLength={250} style={styles.input} />
          ) : null}

          {valid && count != null ? <Text style={styles.deduct}>Deducts {formatMoney(item.unit_price * count)} from this sale and restores its stock.</Text> : null}
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}

          <ActionButtonRow>
            <ManagerActionButton label="Cancel" variant="secondary" disabled={pending} onPress={requestClose} />
            <ManagerActionButton label="Review void" variant="destructive" disabled={pending} loading={pending} onPress={review} />
          </ActionButtonRow>
        </View>
      </ManagerBottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  // a small red icon button at the end of the receipt line (its name is read out: "Void item: <name>")
  voidButton: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FEE2E2' },
  pressed: { opacity: 0.7 },
  sheet: { gap: 14, paddingHorizontal: 4, paddingBottom: 8 },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  itemCard: { gap: 2, padding: 12, borderRadius: 14, backgroundColor: managerColors.cardSurface },
  itemName: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 15 },
  itemMeta: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13 },
  field: { gap: 8 },
  label: { color: managerColors.subtext, fontFamily: 'Inter_600SemiBold', fontSize: 12, letterSpacing: 0.8, textTransform: 'uppercase' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepButton: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: '#EAF0FB' },
  stepOff: { opacity: 0.4 },
  stepSymbol: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold', fontSize: 22, lineHeight: 26 },
  qtyInput: {
    flex: 1,
    minWidth: 0,
    height: 48,
    borderWidth: 1.5,
    borderColor: managerColors.cardBorder,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    textAlign: 'center',
    color: managerColors.ink,
    fontFamily: 'Inter_700Bold',
    fontSize: 18,
  },
  help: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    color: managerColors.ink,
    fontFamily: 'Inter_500Medium',
    fontSize: 16,
  },
  deduct: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 13 },
  error: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 13 },
});
