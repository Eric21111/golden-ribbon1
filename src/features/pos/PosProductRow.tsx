import Ionicons from '@react-native-vector-icons/ionicons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { GlyphIcon } from '@/components/GlyphIcon';
import { managerColors, statChipColors } from '@/components/dashboard/theme';
import { getCategoryIndicator } from '@/features/products/productCategoryIndicator';
import { formatMoney, formatProductPrice } from '@/lib/format';
import type { InventoryItem } from '@/types/models';
import { unavailableIngredientNames } from './posAvailability';
import { isPosItemOutOfStock } from './posInventory';

interface PosProductRowProps {
  item: InventoryItem;
  /** Total quantity of this product already in the order, across all variants. */
  cartQuantity: number;
  onPress: () => void;
}

/** The price, and "From" above it when the options cost different amounts (the cheapest is shown). */
function priceParts(item: InventoryItem): { from: boolean; value: string } {
  const variants = item.variants ?? [];
  if (variants.length === 0) return { from: false, value: formatProductPrice(item.product) };
  const prices = variants.map((variant) => variant.selling_price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return { from: min !== max, value: formatMoney(min) };
}

export function PosProductRow({ item, cartQuantity, onPress }: PosProductRowProps) {
  // Out of stock: the product itself, or every one of its options. Greyed out with a red "Out of stock"; cannot be opened.
  const outOfStock = isPosItemOutOfStock(item);
  const missing = outOfStock ? unavailableIngredientNames(item) : [];
  const indicator = getCategoryIndicator(item.product.product_category);
  const tint = statChipColors[indicator.color];
  const price = priceParts(item);

  const content = (
    <View style={styles.row}>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={indicator.label}
        style={[styles.iconChip, { backgroundColor: tint.chip }, outOfStock && styles.iconChipOut]}
      >
        <GlyphIcon name={indicator.icon} size={19} color={outOfStock ? managerColors.subtext : tint.icon} />
      </View>
      <View style={styles.body}>
        <View style={styles.line1}>
          <Text style={[styles.name, outOfStock && styles.nameMuted]}>{item.product.name}</Text>
          <View style={styles.priceGroup}>
            {cartQuantity > 0 ? (
              <View style={styles.badge}>
                <Text style={styles.badgeLabel}>×{cartQuantity}</Text>
              </View>
            ) : null}
            <View style={styles.priceStack}>
              {price.from ? <Text style={styles.priceFrom}>From</Text> : null}
              <Text style={[styles.price, outOfStock && styles.priceMuted]}>{price.value}</Text>
            </View>
          </View>
        </View>
        <Text style={[styles.stock, outOfStock && styles.stockOut]}>
          {outOfStock ? (missing.length ? `Out of stock · Needs ${missing.join(', ')}` : 'Out of stock') : `Available: ${Math.trunc(item.quantity_on_hand)} pcs`}
        </Text>
      </View>
      {outOfStock ? null : (
        <Ionicons name="chevron-forward" size={18} color={managerColors.subtext} style={styles.chevron} />
      )}
    </View>
  );

  if (outOfStock) {
    return <View style={[styles.card, styles.cardOut]}>{content}</View>;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Select ${item.product.name}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    shadowColor: '#0A1224',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 1,
  },
  cardOut: { backgroundColor: '#F8F9FB', shadowOpacity: 0, elevation: 0 },
  pressed: { backgroundColor: managerColors.cardSurface },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  iconChip: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconChipOut: { backgroundColor: managerColors.cardBorder },
  body: { flex: 1, minWidth: 0, gap: 4 },
  line1: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  // a long product name wraps to more lines; the price beside it keeps its own line
  name: { flex: 1, minWidth: 0, color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 15.5 },
  nameMuted: { color: managerColors.subtext },
  priceGroup: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  priceStack: { alignItems: 'flex-end' },
  priceFrom: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 11, lineHeight: 14 },
  price: { color: managerColors.royalBlue, fontFamily: 'Inter_600SemiBold', fontSize: 15 },
  priceMuted: { color: managerColors.subtext },
  badge: {
    backgroundColor: '#CFF3E8',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeLabel: { color: managerColors.teal, fontFamily: 'Inter_700Bold', fontSize: 11.5 },
  stock: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 12.5 },
  stockOut: { color: '#B91C1C' },
  chevron: { marginLeft: -2 },
});
