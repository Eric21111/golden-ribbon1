import Ionicons from '@react-native-vector-icons/ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { FormField } from '@/components/FormField';
import { Screen } from '@/components/Screen';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerScreenHeader } from '@/components/dashboard/ManagerScreenHeader';
import { managerColors, statChipColors } from '@/components/dashboard/theme';
import { useAuth } from '@/features/auth/AuthProvider';
import { QuantityDoneScreen, QuantityReviewScreen } from '@/features/stock/QuantityReviewScreens';
import { cashierDrinkFieldErrors, cashierDrinkPayload, type CashierDrinkPayload } from '@/features/stock/cashierDrinkPurchase';
import { clearCashierDrinkJournal, readCashierDrinkJournal, writeCashierDrinkJournal } from '@/features/stock/cashierDrinkJournal';
import { formatMoney, makeIdempotencyKey } from '@/lib/format';
import {
  PIECE_OPS_MAX,
  acceptsPieceOpsQuantityText,
  formatHalfStepDisplay,
  nudgePieceOpsQuantity,
} from '@/lib/halfStepQuantity';
import { getCashierDrinkErrorMessage, isUncertainCashierDrinkError } from '@/lib/errors';
import { queryKeys } from '@/lib/queryKeys';
import { createCashierDrinkPurchase } from '@/services/inventoryService';

type Step = 'form' | 'review' | 'done';

function DrinkFacts({ branchName, price }: { branchName: string; price?: string }) {
  const rows: {
    key: string;
    icon: 'pricetag-outline' | 'cube-outline' | 'storefront-outline' | 'cash-outline';
    label: string;
    value?: string;
    badge?: boolean;
    emphasize?: boolean;
  }[] = [
    { key: 'category', icon: 'pricetag-outline', label: 'Category', value: 'Drinks' },
    { key: 'unsold', icon: 'cube-outline', label: 'Keep Unsold Stock at Branch', badge: true },
    { key: 'branch', icon: 'storefront-outline', label: 'Available branch', value: branchName },
    ...(price ? [{ key: 'price', icon: 'cash-outline' as const, label: 'Selling price', value: price, emphasize: true }] : []),
  ];
  return (
    <View style={styles.facts}>
      <View style={styles.factsHead}>
        <View style={styles.sectionIcon}>
          <Ionicons name="information-circle-outline" size={18} color={statChipColors.blue.icon} />
        </View>
        <Text style={styles.sectionTitle}>Drink Details</Text>
      </View>
      {rows.map((row, index) => (
        <View key={row.key} style={[styles.fact, index === rows.length - 1 && styles.factLast]}>
          <View style={styles.factIcon}>
            <Ionicons name={row.icon} size={16} color={statChipColors.blue.icon} />
          </View>
          <Text style={styles.factLabel}>{row.label}</Text>
          {row.badge ? (
            <View style={styles.enabledBadge}>
              <Ionicons name="checkmark-circle" size={14} color="#166534" />
              <Text style={styles.enabledText}>Enabled</Text>
            </View>
          ) : (
            <Text
              style={[styles.factValue, row.emphasize && styles.factValueEmphasis]}
              numberOfLines={2}
            >
              {row.value}
            </Text>
          )}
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
  const [qtyFocused, setQtyFocused] = useState(false);
  // inline messages appear once Review was tried, then follow the fields as they are fixed
  const [attempted, setAttempted] = useState(false);
  const nameRef = useRef<TextInput>(null);
  const priceRef = useRef<TextInput>(null);
  const qtyRef = useRef<TextInput>(null);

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
    setAttempted(true);
    setError('');
    const found = cashierDrinkFieldErrors({ name, sellingPrice: price, quantity });
    if (found.name || found.sellingPrice || found.quantity) {
      // send the cashier to the first field that needs fixing
      const target = found.name ? nameRef : found.sellingPrice ? priceRef : qtyRef;
      target.current?.focus();
      return;
    }
    setStep('review');
  };

  const locked = uncertain || pending || saved === 'unreadable';
  const nameText = frozen?.name ?? name;
  const priceText = frozen?.sellingPrice ?? price;
  const qtyText = frozen?.quantity ?? quantity;
  const qtyNumber = Number(qtyText || '0');
  const safeQty = Number.isFinite(qtyNumber) ? qtyNumber : 0;
  const atMin = safeQty <= 0;
  const problems = attempted && !frozen
    ? cashierDrinkFieldErrors({ name: nameText, sellingPrice: priceText, quantity: qtyText })
    : {};

  const setQty = (value: string) => {
    if (locked) return;
    if (acceptsPieceOpsQuantityText(value)) setQuantity(value);
  };

  return (
    <Screen backgroundColor="#FFFFFF" edges={['top']} scroll={false} contentContainerStyle={styles.screen}>
      <View style={styles.layout}>
        <ManagerScreenHeader title="Create Drink Product" subtitle={branchName} showBack onBack={onClose} />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.card}>
            <View style={styles.sectionHead}>
              <View style={styles.sectionIcon}>
                <Ionicons name="cafe-outline" size={18} color={statChipColors.blue.icon} />
              </View>
              <Text style={styles.sectionTitle}>Drink details</Text>
            </View>
            <FormField
              ref={nameRef}
              label="Product name"
              required
              value={nameText}
              onChangeText={(value) => setName(value.slice(0, 120))}
              editable={!locked}
              autoCapitalize="words"
              maxLength={120}
              placeholder="e.g. Bottled Water"
              returnKeyType="next"
              blurOnSubmit={false}
              onSubmitEditing={() => priceRef.current?.focus()}
              error={problems.name}
              accentColor={managerColors.royalBlue}
              labelStyle={styles.fieldLabel}
              style={styles.fieldInput}
            />
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>
                Selling price<Text style={styles.required}> *</Text>
              </Text>
              <View style={[styles.priceBox, Boolean(problems.sellingPrice) && styles.inputInvalid]}>
                <View style={styles.currencyChip}>
                  <Text style={styles.currency}>₱</Text>
                </View>
                <TextInput
                  ref={priceRef}
                  accessibilityLabel="Selling price"
                  value={priceText}
                  editable={!locked}
                  keyboardType="decimal-pad"
                  placeholder="0.00"
                  placeholderTextColor={managerColors.subtext}
                  returnKeyType="next"
                  blurOnSubmit={false}
                  onSubmitEditing={() => qtyRef.current?.focus()}
                  underlineColorAndroid="transparent"
                  onChangeText={(value) => {
                    if (locked) return;
                    if (value === '' || /^\d{0,10}(\.\d{0,2})?$/.test(value)) setPrice(value);
                  }}
                  style={styles.priceInput}
                />
              </View>
              {problems.sellingPrice ? <Text style={styles.fieldError}>{problems.sellingPrice}</Text> : null}
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.sectionHead}>
              <View style={styles.sectionIcon}>
                <Ionicons name="cube-outline" size={18} color={statChipColors.blue.icon} />
              </View>
              <Text style={styles.sectionTitle}>{`Stock for ${branchName}`}</Text>
            </View>
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>
                Purchased quantity<Text style={styles.required}> *</Text>
              </Text>
              <View
                style={[
                  styles.stepper,
                  qtyFocused && styles.stepperFocused,
                  Boolean(problems.quantity) && styles.inputInvalid,
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Decrease purchased quantity"
                  hitSlop={6}
                  disabled={locked || atMin}
                  onPress={() => setQty(formatHalfStepDisplay(nudgePieceOpsQuantity(safeQty, -1, null, 0, PIECE_OPS_MAX)))}
                  style={({ pressed }) => [styles.stepperButton, pressed && !atMin && styles.stepperButtonPressed]}
                >
                  <Text style={[styles.stepperSymbol, (locked || atMin) && styles.stepperSymbolDisabled]}>−</Text>
                </Pressable>
                <TextInput
                  ref={qtyRef}
                  accessibilityLabel="Purchased quantity"
                  keyboardType="decimal-pad"
                  value={qtyText}
                  editable={!locked}
                  placeholder="0"
                  placeholderTextColor={managerColors.subtext}
                  returnKeyType="done"
                  selectTextOnFocus
                  underlineColorAndroid="transparent"
                  onFocus={() => setQtyFocused(true)}
                  onBlur={() => setQtyFocused(false)}
                  onChangeText={setQty}
                  style={styles.stepperInput}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Increase purchased quantity"
                  hitSlop={6}
                  disabled={locked}
                  onPress={() => setQty(formatHalfStepDisplay(nudgePieceOpsQuantity(safeQty, 1, null, 0, PIECE_OPS_MAX)))}
                  style={({ pressed }) => [styles.stepperButton, pressed && styles.stepperButtonPressed]}
                >
                  <Text style={[styles.stepperSymbol, locked && styles.stepperSymbolDisabled]}>+</Text>
                </Pressable>
              </View>
              {problems.quantity ? <Text style={styles.fieldError}>{problems.quantity}</Text> : null}
            </View>
            <View style={styles.infoNote}>
              <Ionicons name="information-circle-outline" size={18} color={managerColors.royalBlue} />
              <Text style={styles.infoText}>{`Unsold stock stays at ${branchName} instead of returning to Main.`}</Text>
            </View>
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}
          {uncertain ? <Text style={styles.note}>These details stay the same until the retry finishes.</Text> : null}
        </ScrollView>
        <View style={styles.footer}>
          <ManagerActionButton
            label="Review drink"
            icon="arrow-forward-outline"
            disabled={pending}
            onPress={review}
          />
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, padding: 0, gap: 0 },
  layout: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: { padding: 20, gap: 14, paddingBottom: 20 },
  card: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    padding: 16,
    gap: 14,
    shadowColor: '#0A1224',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 1,
  },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sectionIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: statChipColors.blue.chip,
  },
  sectionTitle: { flex: 1, color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 16 },
  field: { gap: 6 },
  fieldLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: managerColors.ink },
  required: { color: '#B91C1C', fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  fieldInput: {
    minHeight: 52,
    fontFamily: 'Inter_400Regular',
    backgroundColor: '#FFFFFF',
    borderColor: managerColors.cardBorder,
    borderRadius: 12,
  },
  priceBox: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    paddingLeft: 6,
    paddingRight: 14,
  },
  currencyChip: {
    width: 40,
    height: 40,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: statChipColors.blue.chip,
  },
  currency: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold', fontSize: 16 },
  priceInput: {
    flex: 1,
    minHeight: 50,
    color: managerColors.ink,
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    paddingVertical: 12,
  },
  inputInvalid: { borderColor: '#B91C1C' },
  fieldError: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
  stepper: {
    flexDirection: 'row',
    alignItems: 'stretch',
    alignSelf: 'stretch',
    width: '100%',
    height: 52,
    borderWidth: 1.5,
    borderColor: managerColors.cardBorder,
    borderRadius: 12,
    backgroundColor: managerColors.cardSurface,
    overflow: 'hidden',
  },
  stepperFocused: { borderColor: managerColors.royalBlue, backgroundColor: '#FFFFFF' },
  stepperButton: {
    width: 52,
    flexGrow: 0,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EAF0FB',
  },
  stepperButtonPressed: { backgroundColor: statChipColors.blue.chip },
  stepperSymbol: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold', fontSize: 22, lineHeight: 26 },
  stepperSymbolDisabled: { color: '#B6C0D4' },
  stepperInput: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    height: 52,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
    color: managerColors.ink,
    fontFamily: 'Inter_700Bold',
    fontSize: 20,
    textAlign: 'center',
    paddingVertical: 0,
  },
  infoNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#EAF0FB',
    borderRadius: 12,
    padding: 12,
  },
  infoText: { flex: 1, color: managerColors.ink, fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
  footer: {
    padding: 20,
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
  },
  facts: {
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
    shadowColor: '#0A1224',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 1,
  },
  factsHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F4F8FF',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: managerColors.cardBorder,
  },
  fact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: managerColors.cardBorder,
  },
  factLast: { borderBottomWidth: 0 },
  factIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: statChipColors.blue.chip,
    flexShrink: 0,
  },
  factLabel: { flex: 1, minWidth: 0, color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
  factValue: {
    flexShrink: 1,
    maxWidth: '46%',
    color: managerColors.ink,
    fontFamily: 'Inter_700Bold',
    fontSize: 14,
    lineHeight: 18,
    textAlign: 'right',
  },
  factValueEmphasis: { color: managerColors.royalBlue },
  enabledBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 4,
    backgroundColor: '#DCFCE7',
    borderRadius: 999,
    paddingLeft: 6,
    paddingRight: 10,
    paddingVertical: 4,
  },
  enabledText: { color: '#166534', fontFamily: 'Inter_600SemiBold', fontSize: 12 },
  error: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
  note: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
});
