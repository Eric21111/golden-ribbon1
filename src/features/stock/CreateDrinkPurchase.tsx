import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { FormField } from '@/components/FormField';
import { Screen } from '@/components/Screen';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerScreenHeader } from '@/components/dashboard/ManagerScreenHeader';
import { managerColors } from '@/components/dashboard/theme';
import { useAuth } from '@/features/auth/AuthProvider';
import { QuantityDoneScreen, QuantityReviewScreen } from '@/features/stock/QuantityReviewScreens';
import { cashierDrinkDraftError, cashierDrinkPayload, type CashierDrinkPayload } from '@/features/stock/cashierDrinkPurchase';
import { clearCashierDrinkJournal, readCashierDrinkJournal, writeCashierDrinkJournal } from '@/features/stock/cashierDrinkJournal';
import { formatMoney, makeIdempotencyKey } from '@/lib/format';
import { acceptsPieceOpsQuantityText } from '@/lib/halfStepQuantity';
import { getCashierDrinkErrorMessage, isUncertainCashierDrinkError } from '@/lib/errors';
import { queryKeys } from '@/lib/queryKeys';
import { createCashierDrinkPurchase } from '@/services/inventoryService';

type Step = 'form' | 'review' | 'done';

function DrinkFacts({ branchName, price }: { branchName: string; price?: string }) {
  const rows = [
    ['Category', 'Drinks'],
    ['Keep Unsold Stock at Branch', 'Enabled'],
    ['Available branch', branchName],
    ...(price ? [['Selling price', price]] : []),
  ];
  return (
    <View style={styles.facts}>
      {rows.map(([label, value], index) => (
        <View key={label} style={[styles.fact, index === rows.length - 1 && styles.factLast]}>
          <Text style={styles.factLabel}>{label}</Text>
          <Text style={styles.factValue}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

/** One universal drink and its first local purchase, for this cashier's branch only. */
export function CreateDrinkPurchase({ onClose, onFinished }: { onClose: () => void; onFinished: () => void }) {
  const { profile } = useAuth();
  const client = useQueryClient();
  const userId = profile?.id ?? null;
  const branchId = profile?.branch_id ?? null;
  const branchName = profile?.branch?.name ?? 'Branch';
  const saved = readCashierDrinkJournal(userId, branchId);
  const restored = saved && saved !== 'unreadable' ? saved : null;
  const keyRef = useRef(restored?.key ?? makeIdempotencyKey('cashier-drink'));
  const lockRef = useRef(false);
  const [name, setName] = useState(restored?.name ?? '');
  const [price, setPrice] = useState(restored?.sellingPrice ?? '');
  const [quantity, setQuantity] = useState(restored?.quantity ?? '');
  const [step, setStep] = useState<Step>(restored?.done ? 'done' : restored ? 'review' : 'form');
  const [error, setError] = useState(saved === 'unreadable'
    ? 'Unable to read the saved drink request. Retry recovery before creating another drink.'
    : restored && !restored.done
      ? 'The result is uncertain. Retry sends the same name, price, and quantity so stock is not added twice.'
      : '');
  const [uncertain, setUncertain] = useState(Boolean(restored && !restored.done));
  const [frozen, setFrozen] = useState<CashierDrinkPayload | null>(restored
    ? { name: restored.name, sellingPrice: restored.sellingPrice, quantity: restored.quantity }
    : null);
  const [pending, setPending] = useState(false);
  const [finishError, setFinishError] = useState('');

  const current = frozen ?? cashierDrinkPayload({ name, sellingPrice: price, quantity });
  const priceLabel = Number(current.sellingPrice) > 0 ? formatMoney(Number(current.sellingPrice)) : current.sellingPrice;

  const refresh = async () => {
    const branchId = profile?.branch_id ?? '';
    await Promise.all([
      client.invalidateQueries({ queryKey: ['local-purchase-catalog'] }),
      client.invalidateQueries({ queryKey: ['inventory'] }),
      client.invalidateQueries({ queryKey: ['cashier-day-stock'] }),
      client.invalidateQueries({ queryKey: ['products'] }),
      client.invalidateQueries({ queryKey: ['cashier-product-categories'] }),
      client.invalidateQueries({ queryKey: queryKeys.cashierPosInventory(branchId) }),
    ]);
  };

  const confirm = async () => {
    if (lockRef.current || saved === 'unreadable') return;
    const snapshot = frozen ?? cashierDrinkPayload({ name, sellingPrice: price, quantity });
    const journal = { ...snapshot, key: keyRef.current, done: false };
    if (!writeCashierDrinkJournal(userId, branchId, journal)) {
      setError('Unable to save this drink request on this device. Free device storage and retry. No drink was created.');
      return;
    }
    lockRef.current = true;
    setPending(true);
    setFrozen(snapshot);
    setError('');
    try {
      await createCashierDrinkPurchase({
        name: snapshot.name,
        sellingPrice: snapshot.sellingPrice,
        quantity: snapshot.quantity,
        idempotencyKey: keyRef.current,
      });
      writeCashierDrinkJournal(userId, branchId, { ...journal, done: true });
      await refresh();
      setStep('done');
    } catch (failure) {
      setError(getCashierDrinkErrorMessage(failure));
      if (isUncertainCashierDrinkError(failure)) {
        setUncertain(true);
      } else if (clearCashierDrinkJournal(userId, branchId)) {
        setFrozen(null);
        setUncertain(false);
      } else {
        setUncertain(true);
      }
    } finally {
      lockRef.current = false;
      setPending(false);
    }
  };

  const finish = () => {
    if (!clearCashierDrinkJournal(userId, branchId)) {
      setFinishError('Unable to finish drink recovery. Free device storage and tap Back to purchases again.');
      return;
    }
    onFinished();
  };

  if (step === 'done') {
    return (
      <QuantityDoneScreen
        title="Drink created"
        subtitle={branchName}
        heading={`${current.name} and its purchased stock were added at ${branchName}.`}
        lines={[{
          id: 'created-drink',
          name: current.name,
          sku: 'Drinks',
          category: 'drinks',
          quantity: Number(current.quantity),
          caption: `Selling price ${priceLabel}`,
        }]}
        quantityCaption="added"
        doneLabel="Back to purchases"
        note={finishError || null}
        onDone={finish}
        onHeaderBack={finish}
      />
    );
  }

  if (step === 'review') {
    return (
      <QuantityReviewScreen
        title="Review drink"
        subtitle={branchName}
        lines={[{
          id: 'new-drink',
          name: current.name,
          sku: 'Drinks',
          category: 'drinks',
          quantity: Number(current.quantity),
          caption: `Selling price ${priceLabel}`,
        }]}
        quantityCaption="purchasing"
        notes=""
        onNotesChange={() => {}}
        notesMaxLength={0}
        showNotes={false}
        details={<DrinkFacts branchName={branchName} price={priceLabel} />}
        formError={error || null}
        lockedNote={uncertain ? 'Retry sends the same name, price, and quantity.' : null}
        onBack={() => {
          setError('');
          setStep('form');
        }}
        onHeaderBack={() => {
          setError('');
          setStep('form');
        }}
        confirmLabel={uncertain ? 'Retry' : 'Confirm'}
        confirming={pending}
        onConfirm={() => void confirm()}
      />
    );
  }

  const review = () => {
    if (saved === 'unreadable') return;
    const draftError = cashierDrinkDraftError({ name, sellingPrice: price, quantity });
    if (draftError) {
      setError(draftError);
      return;
    }
    setError('');
    setStep('review');
  };

  return (
    <Screen backgroundColor="#FFFFFF" edges={['top']}>
      <ManagerScreenHeader title="Create Drink Product" subtitle={branchName} showBack onBack={onClose} />
      <FormField
        label="Product name"
        value={frozen?.name ?? name}
        onChangeText={(value) => setName(value.slice(0, 120))}
        editable={!uncertain && !pending && saved !== 'unreadable'}
        autoCapitalize="words"
        maxLength={120}
        accentColor={managerColors.royalBlue}
      />
      <FormField
        label="Selling price"
        value={frozen?.sellingPrice ?? price}
        onChangeText={(value) => {
          if (value === '' || /^\d{0,10}(\.\d{0,2})?$/.test(value)) setPrice(value);
        }}
        editable={!uncertain && !pending && saved !== 'unreadable'}
        keyboardType="decimal-pad"
        accentColor={managerColors.royalBlue}
      />
      <FormField
        label="Purchased quantity"
        value={frozen?.quantity ?? quantity}
        onChangeText={(value) => {
          if (acceptsPieceOpsQuantityText(value)) setQuantity(value);
        }}
        editable={!uncertain && !pending && saved !== 'unreadable'}
        keyboardType="decimal-pad"
        accentColor={managerColors.royalBlue}
      />
      <DrinkFacts branchName={branchName} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {uncertain ? <Text style={styles.note}>These details stay the same until the retry finishes.</Text> : null}
      <ManagerActionButton label="Review drink" disabled={pending} onPress={review} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  facts: {
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
  },
  fact: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: managerColors.cardBorder,
  },
  factLast: { borderBottomWidth: 0 },
  factLabel: { flex: 1, color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13 },
  factValue: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 14, textAlign: 'right' },
  error: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
  note: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
});
