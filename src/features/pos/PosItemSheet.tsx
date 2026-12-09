import Ionicons from '@react-native-vector-icons/ionicons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';

import { buttonMinWidth } from '@/components/dashboard/buttonLayout';
import { useMeasuredWidth } from '@/components/dashboard/useMeasuredWidth';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerBottomSheet } from '@/components/dashboard/ManagerBottomSheet';
import { managerColors } from '@/components/dashboard/theme';
import { CategoryIcon } from '@/features/products/CategoryIcon';
import { sortMealVariants } from '@/features/pos/pricingPrograms';
import { isPosItemOutOfStock } from '@/features/pos/posInventory';
import { QUANTITY_BOX_MAX_FONT_SCALE, formatMoney, quantityBoxWidth } from '@/lib/format';
import { toCents } from '@/lib/money';
import type { PosDrinkChoice } from '@/stores/cartStore';
import type { InventoryItem, PosVariant } from '@/types/models';

const STEPPER_BUTTON_WIDTH = 40;
const ACTION_ROW_GAP = 12;

type PosItemSheetProps = {
  item: InventoryItem | null;
  /** Cart quantity for this product, keyed by variant id (null key = no variant / single price). */
  quantityByVariant: Map<string | null, number>;
  /** Cart quantity per line when a drink is chosen, keyed "<variantId>:<drinkId>". */
  quantityByLine?: Map<string, number>;
  /** `drink` is set when the option includes a drink: the one the cashier picked. */
  onAdd: (variant: PosVariant | null, quantity: number, drink?: PosDrinkChoice | null) => void;
  onClose: () => void;
  onCorrectStock?: () => void;
  /** The same item with limits for an empty order (stock alone): tells "Out of stock" from "Max in order". */
  stockOnlyItem?: InventoryItem | null;
};

export function PosItemSheet({
  item,
  quantityByVariant,
  quantityByLine,
  onAdd,
  onClose,
  onCorrectStock,
  stockOnlyItem = null,
}: PosItemSheetProps) {
  const variants = useMemo(() => sortMealVariants(item?.variants ?? []), [item?.variants]);
  const hasVariants = variants.length > 0;
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [selectedDrinkId, setSelectedDrinkId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [draft, setDraft] = useState('1');
  const { fontScale, width: windowWidth } = useWindowDimensions();
  // measured before the first paint (no jump between "beside the stepper" and "under it"); the estimate is the sheet's width
  const actionRow = useMeasuredWidth(windowWidth - 32);

  const totalInCart = useMemo(
    () => [...quantityByVariant.values()].reduce((sum, qty) => sum + qty, 0),
    [quantityByVariant],
  );
  // How many more of an option fit, counting the cart (an option with drinks: its best drink). 0 = out of stock or
  // unavailable: the option is greyed out and cannot be picked.
  const variantLeft = (variant: PosVariant): number => {
    if (variant.unavailable) return 0;
    const drinks = variant.drink_options ?? [];
    if (drinks.length > 0) {
      return Math.max(0, ...drinks.map((option) => option.max_quantity - (quantityByLine?.get(`${variant.id}:${option.id}`) ?? 0)));
    }
    if (variant.max_quantity != null) return Math.max(0, variant.max_quantity - (quantityByVariant.get(variant.id) ?? 0));
    return Math.max(0, (item?.quantity_on_hand ?? 0) - totalInCart);
  };

  // Two different reasons nothing more can be added. Out of stock: the branch has none (the server's sellable quantity, not
  // the cart). Max in order: there is stock, but the order already holds all of it (this line, or other lines using the same
  // stock). Both are greyed out and cannot be picked; only "Out of stock" is red.
  // stockOnlyItem holds the limits for an empty order (exact). Without it: with nothing in the order the limit can only
  // come from the stock; otherwise the server's sellable quantity decides.
  const stockOnlyVariant = (variantId: string) => stockOnlyItem?.variants?.find((variant) => variant.id === variantId);
  const orderEmpty = totalInCart === 0 && ![...(quantityByLine?.values() ?? [])].some((qty) => qty > 0);
  const variantOutOfStock = (variant: PosVariant): boolean => {
    if (variant.unavailable === true) return true;
    if (stockOnlyItem) return (stockOnlyVariant(variant.id)?.max_quantity ?? 0) <= 0;
    if (orderEmpty) return true;
    return variant.sellable_quantity != null ? variant.sellable_quantity <= 0 : (item?.quantity_on_hand ?? 0) <= 0;
  };

  const openedProduct = useRef<string | null>(null);
  // Opening picks the first option that is in stock (none when all are out). A stock refresh never switches the
  // cashier's choice to another option: if the chosen one runs out it is simply no longer selected.
  useEffect(() => {
    if (!item) {
      openedProduct.current = null;
      return;
    }
    const newlyOpened = openedProduct.current !== item.product.id;
    openedProduct.current = item.product.id;
    setSelectedVariantId((previous) =>
      !newlyOpened && previous && variants.some((variant) => variant.id === previous)
        ? previous
        : variants.find((variant) => variantLeft(variant) > 0)?.id ?? null,
    );
    if (newlyOpened) {
      setQuantity(1);
      setDraft('1');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  const chosenVariant = hasVariants ? variants.find((variant) => variant.id === selectedVariantId) ?? null : null;
  const selectedVariant: PosVariant | null = chosenVariant && variantLeft(chosenVariant) > 0 ? chosenVariant : null;
  const anyVariantLeft = variants.some((variant) => variantLeft(variant) > 0);

  // Drink Choice: an option that includes a drink needs exactly one of its eligible drinks. Each drink has its own
  // limit (stock left for that meal + drink, counting the whole cart).
  const drinkOptions = selectedVariant?.drink_options ?? [];
  const needsDrink = drinkOptions.length > 0;
  const lineQuantity = (drinkId: string) => quantityByLine?.get(`${selectedVariant?.id ?? ''}:${drinkId}`) ?? 0;
  const drinkLeft = (option: { id: string; max_quantity: number }) => Math.max(0, option.max_quantity - lineQuantity(option.id));
  // A drink with nothing left: out of stock when the stock alone allows none, else the order already holds what is left.
  // Without stockOnlyItem: out of stock unless this meal + drink line is already in the order.
  const drinkOutOfStock = (drinkId: string): boolean => {
    if (stockOnlyItem) {
      const option = stockOnlyVariant(selectedVariant?.id ?? '')?.drink_options?.find((drink) => drink.id === drinkId);
      return (option?.max_quantity ?? 0) <= 0;
    }
    return lineQuantity(drinkId) === 0;
  };
  const selectedDrink = needsDrink ? drinkOptions.find((option) => option.id === selectedDrinkId) ?? null : null;

  // Start on the first drink that is in stock, and re-pick when the option changes or the chosen drink runs out.
  useEffect(() => {
    if (!needsDrink) {
      setSelectedDrinkId(null);
      return;
    }
    const current = drinkOptions.find((option) => option.id === selectedDrinkId);
    if (current && drinkLeft(current) > 0) return;
    setSelectedDrinkId(drinkOptions.find((option) => drinkLeft(option) > 0)?.id ?? drinkOptions[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedVariant?.id, item, quantityByLine]);

  // Shared-stock aware: the cap of the selected line (max_quantity) minus what that line already has in the cart.
  // Without recipe data it is the original per-product remaining stock. No option selected (all out) = nothing to add.
  const remaining = !item || (hasVariants && !selectedVariant)
    ? 0
    : needsDrink
      ? selectedDrink
        ? drinkLeft(selectedDrink)
        : 0
      : selectedVariant?.max_quantity != null
      ? Math.max(0, selectedVariant.max_quantity - (quantityByVariant.get(selectedVariant.id) ?? 0))
      : !hasVariants && item.max_quantity != null
        ? Math.max(0, item.max_quantity - (quantityByVariant.get(null) ?? 0))
        : Math.max(0, item.quantity_on_hand - totalInCart);
  const atLimit = quantity >= remaining;
  const canAdd = remaining > 0 && quantity > 0 && (!needsDrink || selectedDrink !== null);

  useEffect(() => {
    const next = Math.min(Math.max(quantity, remaining > 0 ? 1 : 0), remaining);
    setQuantity(next);
    setDraft(next > 0 ? String(next) : '');
    // Only re-clamp when the ceiling changes (new item / variant / cart change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remaining]);

  const commitDraft = (raw: string) => {
    if (raw === '') {
      setQuantity(0);
      return;
    }
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return;
    const next = Math.min(Math.max(0, parsed), remaining);
    setQuantity(next);
    setDraft(next > 0 ? String(next) : '');
  };

  const price = selectedVariant ? selectedVariant.selling_price : item?.product.selling_price ?? 0;
  const subtotal = (toCents(price) * quantity) / 100;
  // no amount while nothing can be added (e.g. every option out of stock)
  const addLabel = quantity > 0 && remaining > 0 ? `Add · ${formatMoney(subtotal)}` : 'Add';
  // The stepper and Add share a row while "Add · ₱…" fits on one line beside it; a large amount on a small phone (or a large
  // system font) puts Add on its own full-width line under the stepper instead of wrapping or cutting the amount.
  const stepperWidth = STEPPER_BUTTON_WIDTH * 2 + quantityBoxWidth(draft, { min: 48, fontSize: 17, fontScale }) + 3;
  const addStacked =
    buttonMinWidth(addLabel, { fontScale }) > actionRow.width - stepperWidth - ACTION_ROW_GAP;

  // With options and none selected: out of stock only when every option is; otherwise the cashier still has to choose.
  const soldOut = hasVariants && !selectedVariant ? !anyVariantLeft : remaining <= 0;
  // Nothing to add is "Out of stock" when the branch has none, else "Max in order" (the order already holds what is left).
  const itemOutOfStock = !item
    ? false
    : isPosItemOutOfStock(item) ||
      (hasVariants ? variants.every(variantOutOfStock) : stockOnlyItem ? (stockOnlyItem.max_quantity ?? 0) <= 0 : orderEmpty);
  const unitsLeft = soldOut
    ? itemOutOfStock ? 'Out of stock' : 'Max in order'
    : hasVariants && !selectedVariant ? 'Choose an option' : `${remaining} available`;

  return (
    <ManagerBottomSheet visible={item != null} title="Select item" onClose={onClose} scroll>
      {item ? (
        <View style={styles.body}>
          <View style={styles.heading}>
            <CategoryIcon category={item.product.product_category} size={44} decorative />
            <View style={styles.headingCopy}>
              <Text style={styles.name} numberOfLines={2}>{item.product.name}</Text>
              <Text style={[styles.stock, soldOut && (itemOutOfStock ? styles.stockOut : styles.stockLimit)]}>
                {item.product.sku} · {unitsLeft}
              </Text>
            </View>
            {hasVariants ? null : <Text style={styles.headingPrice}>{formatMoney(price)}</Text>}
          </View>

          {hasVariants ? (
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>Choose an option</Text>
              <View style={styles.optionList}>
                {variants.map((variant) => {
                  const selected = variant.id === selectedVariant?.id;
                  const unavailable = variant.unavailable === true;
                  // out of stock (counting the cart) or unavailable: greyed out, red note instead of the price, not pickable
                  const blocked = unavailable || variantLeft(variant) <= 0;
                  const outOfStock = blocked && variantOutOfStock(variant);
                  const note = unavailable ? 'Unavailable' : outOfStock ? 'Out of stock' : 'Max in order';
                  return (
                    <Pressable
                      key={variant.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected, disabled: blocked }}
                      accessibilityLabel={
                        unavailable
                          ? `${variant.name}, unavailable`
                          : outOfStock
                            ? `${variant.name}, out of stock`
                            : blocked
                              ? `${variant.name}, maximum already in the order`
                              : variant.name
                      }
                      disabled={blocked}
                      onPress={() => setSelectedVariantId(variant.id)}
                      style={({ pressed }) => [
                        styles.option,
                        selected && styles.optionSelected,
                        blocked && styles.optionOut,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Ionicons
                        name={selected ? 'radio-button-on' : 'radio-button-off'}
                        size={20}
                        color={selected ? managerColors.royalBlue : managerColors.subtext}
                      />
                      <Text style={[styles.optionName, selected && styles.optionNameSelected]}>
                        {variant.name}
                      </Text>
                      <Text
                        style={[
                          styles.optionPrice,
                          selected && styles.optionPriceSelected,
                          blocked && (unavailable || outOfStock ? styles.optionPriceOut : styles.optionPriceLimit),
                        ]}
                      >
                        {blocked ? note : formatMoney(variant.selling_price)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {needsDrink ? (
            <View style={styles.section}>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionLabel}>Choose a drink</Text>
                <Text style={styles.sectionNote}>Included in price</Text>
              </View>
              <View style={styles.drinkRow}>
                {drinkOptions.map((option) => {
                  const selected = option.id === selectedDrink?.id;
                  const out = drinkLeft(option) <= 0;
                  const atOrderLimit = out && !drinkOutOfStock(option.id);
                  return (
                    <Pressable
                      key={option.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected, disabled: out }}
                      accessibilityLabel={
                        atOrderLimit
                          ? `${option.name}, maximum already in the order`
                          : out
                            ? `${option.name}, out of stock`
                            : `Drink: ${option.name}`
                      }
                      disabled={out}
                      onPress={() => setSelectedDrinkId(option.id)}
                      style={({ pressed }) => [
                        styles.drinkChip,
                        selected && styles.drinkChipSelected,
                        out && styles.optionOut,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Ionicons
                        name="cafe-outline"
                        size={16}
                        color={selected ? managerColors.royalBlue : managerColors.subtext}
                      />
                      <View style={styles.drinkCopy}>
                        <Text style={[styles.drinkName, selected && styles.optionNameSelected]}>{option.name}</Text>
                        {out ? (
                          <Text style={atOrderLimit ? styles.drinkLimit : styles.drinkOut}>
                            {atOrderLimit ? 'Max in order' : 'Out of stock'}
                          </Text>
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          <View ref={actionRow.ref} onLayout={actionRow.onLayout} style={[styles.actionRow, addStacked && styles.actionRowStacked]}>
            <View style={[styles.stepperPill, addStacked && styles.stepperPillStacked]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Decrease quantity"
                hitSlop={8}
                disabled={quantity <= 0}
                onPress={() => commitDraft(String(Math.max(0, quantity - 1)))}
                style={({ pressed }) => [
                  styles.stepperButton,
                  pressed && quantity > 0 && styles.stepperButtonPressed,
                ]}
              >
                <Text style={[styles.stepperSymbol, quantity <= 0 && styles.stepperSymbolDisabled]}>−</Text>
              </Pressable>
              <TextInput
                accessibilityLabel="Quantity"
                keyboardType="number-pad"
                value={draft}
                placeholder="0"
                placeholderTextColor={managerColors.subtext}
                maxLength={6}
                selectTextOnFocus
                onChangeText={(value) => {
                  if (value === '' || /^\d{1,6}$/.test(value)) {
                    setDraft(value);
                    if (value !== '') commitDraft(value);
                  }
                }}
                onBlur={() => commitDraft(draft)}
                maxFontSizeMultiplier={QUANTITY_BOX_MAX_FONT_SCALE}
                style={[styles.quantityInput, { width: quantityBoxWidth(draft, { min: 48, fontSize: 17, fontScale }) }]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Increase quantity"
                hitSlop={8}
                disabled={atLimit || remaining <= 0}
                onPress={() => commitDraft(String(quantity + 1))}
                style={({ pressed }) => [
                  styles.stepperButton,
                  pressed && !atLimit && styles.stepperButtonPressed,
                ]}
              >
                <Text style={[styles.stepperSymbol, (atLimit || remaining <= 0) && styles.stepperSymbolDisabled]}>
                  +
                </Text>
              </Pressable>
            </View>
            <View style={addStacked ? styles.addButtonStacked : styles.addButton}>
              <ManagerActionButton
                label={addLabel}
                disabled={!canAdd}
                onPress={() => {
                  onAdd(selectedVariant, quantity, selectedDrink ? { id: selectedDrink.id, name: selectedDrink.name } : null);
                  onClose();
                }}
              />
            </View>
          </View>
          {/* only for real out of stock: a full order is changed in the order, not in the stock */}
          {soldOut && itemOutOfStock && onCorrectStock ? <ManagerActionButton label="View branch inventory" variant="secondary" onPress={onCorrectStock} /> : null}
        </View>
      ) : null}
    </ManagerBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 18, paddingBottom: 4 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headingCopy: { flex: 1, minWidth: 0, gap: 3 },
  name: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 17, lineHeight: 22 },
  headingPrice: { color: managerColors.royalBlue, fontFamily: 'Inter_600SemiBold', fontSize: 17 },
  stock: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 12.5 },
  stockOut: { color: '#B91C1C' },
  // "Max in order" is not an error: the order already holds what is left (amber, not red)
  stockLimit: { color: '#92400E' },
  section: { gap: 10 },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  sectionLabel: { color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  sectionNote: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 12 },
  optionList: { gap: 8 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1.5,
    borderColor: managerColors.cardBorder,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    backgroundColor: '#FFFFFF',
  },
  optionSelected: { borderColor: managerColors.royalBlue, backgroundColor: '#F3F7FE' },
  optionOut: { opacity: 0.55 },
  optionPriceOut: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 12.5 },
  optionPriceLimit: { color: '#92400E', fontFamily: 'Inter_500Medium', fontSize: 12.5 },
  optionName: { flex: 1, color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 14.5 },
  optionNameSelected: { color: managerColors.royalBlue },
  optionPrice: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 14 },
  optionPriceSelected: { color: managerColors.royalBlue, fontFamily: 'Inter_600SemiBold' },
  drinkRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  drinkChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexGrow: 1,
    flexBasis: '45%',
    borderWidth: 1.5,
    borderColor: managerColors.cardBorder,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 11,
    backgroundColor: '#FFFFFF',
  },
  drinkChipSelected: { borderColor: managerColors.royalBlue, backgroundColor: '#F3F7FE' },
  drinkCopy: { flexShrink: 1, minWidth: 0 },
  drinkName: { color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  drinkOut: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 11 },
  drinkLimit: { color: '#92400E', fontFamily: 'Inter_500Medium', fontSize: 11 },
  pressed: { opacity: 0.7 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: ACTION_ROW_GAP },
  actionRowStacked: { flexDirection: 'column', alignItems: 'stretch' },
  addButton: { flex: 1, minWidth: 0 },
  addButtonStacked: { alignSelf: 'stretch' },
  stepperPillStacked: { alignSelf: 'center' },
  stepperPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 52,
    borderWidth: 1.5,
    borderColor: managerColors.cardBorder,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
  },
  stepperButton: { width: STEPPER_BUTTON_WIDTH, height: 52, alignItems: 'center', justifyContent: 'center' },
  stepperButtonPressed: { backgroundColor: '#E4E9F2' },
  stepperSymbol: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 20, lineHeight: 24 },
  stepperSymbolDisabled: { color: managerColors.cardBorder },
  quantityInput: {
    width: 48,
    height: 52,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
    color: managerColors.ink,
    fontFamily: 'Inter_700Bold',
    fontSize: 17,
    textAlign: 'center',
    paddingVertical: 0,
  },
});
