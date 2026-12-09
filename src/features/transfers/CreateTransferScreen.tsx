import Ionicons from '@react-native-vector-icons/ionicons';
import { zodResolver } from '@hookform/resolvers/zod';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { z } from 'zod';

import { ConstrainedWidth } from '@/components/ConstrainedWidth';
import { FormField } from '@/components/FormField';
import { Pagination } from '@/components/Pagination';
import { Screen } from '@/components/Screen';
import { FilterChipRow } from '@/components/dashboard/FilterChipRow';
import { BulkQuantityPicker } from '@/features/inventory/BulkQuantityPicker';
import { ActionButtonRow } from '@/components/dashboard/ActionButtonRow';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerBadge } from '@/components/dashboard/ManagerBadge';
import { ManagerBottomSheet } from '@/components/dashboard/ManagerBottomSheet';
import { EmptyState, ErrorState, LoadingState } from '@/components/dashboard/ManagerFeedback';
import { ManagerScreenHeader } from '@/components/dashboard/ManagerScreenHeader';
import { RouteBanner } from '@/components/dashboard/RouteBanner';
import { SearchInput } from '@/components/dashboard/SearchInput';
import { managerColors } from '@/components/dashboard/theme';
import { FilterIconButton, SortIconButton } from '@/components/dashboard/ToolbarIconButtons';
import { useBranchProducts } from '@/hooks/useBranchProducts';
import { useBranches } from '@/hooks/useBranches';
import { CategoryIcon } from '@/features/products/CategoryIcon';
import { ListFilterSummary, ListFiltersSheet } from '@/features/products/ProductFilterControls';
import {
  ALL_LIST_FILTER_KEYS,
  DEFAULT_LIST_FILTERS,
  countListFilters,
  listFilterEmptyMessage,
  matchesListFilters,
  productSearchText,
  type ListFilters,
} from '@/features/products/listFilters';
import { resultCountText } from '@/features/products/productFilters';
import { useClientPagination } from '@/hooks/useClientPagination';
import { useInventory } from '@/hooks/useInventory';
import { useAuth } from '@/features/auth/AuthProvider';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { alertNotice, confirmAction } from '@/lib/confirmAction';
import {
  pendingSendStockFor,
  pendingWriteKey,
  usePendingWriteStore,
  type SendStockPayload,
} from '@/stores/pendingWriteStore';
import { UnconfirmedChangeCard } from '@/components/dashboard/UnconfirmedChangeCard';
import { useSendTransfer } from '@/hooks/useTransfers';
import { getInventoryErrorMessage, isUncertainWriteError } from '@/lib/errors';
import { showToast } from '@/lib/toast';

const TRANSFER_UNCONFIRMED_MESSAGE = "Couldn't confirm the transfer. Retry sends the same transfer, never a second one.";
import { formatLiveStock, formatMoney, isValidPieceQuantity, makeIdempotencyKey, PIECE_QUANTITY_MAX_LENGTH, quantityBoxWidth } from '@/lib/format';
import {
  FRACTIONAL_STOCK_USES_ENABLED,
  acceptsPieceOpsQuantityText,
  formatHalfStepDisplay,
  nudgePieceOpsQuantity,
} from '@/lib/halfStepQuantity';

type StockFilter = 'in_stock' | 'all';
type SortOption = 'name-asc' | 'name-desc' | 'available-desc' | 'available-asc';

const STOCK_FILTER_OPTIONS: Array<{ label: string; value: StockFilter }> = [
  { label: 'In stock', value: 'in_stock' },
  { label: 'All products', value: 'all' },
];

const SORT_OPTIONS: Array<{ label: string; value: SortOption }> = [
  { label: 'Name (A–Z)', value: 'name-asc' },
  { label: 'Name (Z–A)', value: 'name-desc' },
  { label: 'Available (High to Low)', value: 'available-desc' },
  { label: 'Available (Low to High)', value: 'available-asc' },
];

const schema = z
  .object({
    destinationBranchId: z.string().min(1, 'Select a destination branch.'),
    items: z.array(
      z.object({
        product_id: z.string(),
        quantity: z
          .string()
          .regex(
            FRACTIONAL_STOCK_USES_ENABLED ? /^(\d{1,6}(\.5)?)?$/ : /^(\d{1,6})?$/,
            FRACTIONAL_STOCK_USES_ENABLED
              ? 'Enter a whole or half-step stock-unit quantity.'
              : 'Enter a whole stock-unit quantity.',
          ),
      }),
    ),
    notes: z.string().max(1000).optional(),
  })
  .refine((data) => data.items.some((item) => Number(item.quantity) > 0), {
    message: 'Enter a send quantity for at least one product.',
    path: ['items', 'root'],
  });
type Values = z.infer<typeof schema>;

export function CreateTransferScreen() {
  const [review, setReview] = useState<Values | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilter>('in_stock');
  const [sort, setSort] = useState<SortOption>('name-asc');
  const [listFilters, setListFilters] = useState<ListFilters>(DEFAULT_LIST_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const requestKey = useRef(makeIdempotencyKey('send'));
  // A send whose result is not known (no connection, timeout). The server returns the transfer already made for the same key,
  // so Retry reuses the key and the exact request; editing stays locked until the send is answered.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const formInitialized = useRef(false);
  const branches = useBranches();
  const mainBranch = branches.data?.find((branch) => branch.is_main_branch);
  const destinations = branches.data?.filter((branch) => !branch.is_main_branch && branch.is_active) ?? [];
  const inventory = useInventory(mainBranch, true);
  const mutation = useSendTransfer();
  // An unanswered send is kept on the device (payload + key) for this manager at this branch, across app restarts
  const { profile } = useAuth();
  const scope = { userId: profile?.id ?? '', branchId: profile?.branch_id ?? '' };
  const pendingEntries = usePendingWriteStore((state) => state.entries);
  const pendingSend = scope.userId && scope.branchId ? pendingSendStockFor(pendingEntries, scope) : null;
  const pendingKey = pendingWriteKey({ kind: 'send-stock', ...scope });
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const { control, getValues, handleSubmit, reset, setValue, watch, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { destinationBranchId: '', items: [], notes: '' },
  });
  const { fields } = useFieldArray({ control, name: 'items' });
  const selectedBranchId = watch('destinationBranchId');
  // Full catalog (active + inactive) so a product missing here can be
  // recognized as "new to this branch" for a read-only price preview —
  // sending it auto-assigns the product's base selling_price, no input needed.
  const destinationCatalog = useBranchProducts(selectedBranchId, false);
  const catalogByProductId = useMemo(
    () => new Map((destinationCatalog.data ?? []).map((entry) => [entry.product_id, entry])),
    [destinationCatalog.data],
  );

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = fields
      .map((field, index) => ({ field, index, item: inventory.data?.[index] }))
      .filter((row) => {
        if (!row.item) return false;
        if (stockFilter === 'in_stock' && row.item.quantity_on_hand <= 0) return false;
        if (!matchesListFilters(row.item.product, listFilters)) return false;
        if (!term) return true;
        return productSearchText(row.item.product).includes(term);
      });

    return list.sort((a, b) => {
      switch (sort) {
        case 'name-desc':
          return (b.item?.product.name ?? '').localeCompare(a.item?.product.name ?? '');
        case 'available-desc':
          return (b.item?.quantity_on_hand ?? 0) - (a.item?.quantity_on_hand ?? 0);
        case 'available-asc':
          return (a.item?.quantity_on_hand ?? 0) - (b.item?.quantity_on_hand ?? 0);
        default:
          return (a.item?.product.name ?? '').localeCompare(b.item?.product.name ?? '');
      }
    });
  }, [fields, inventory.data, search, stockFilter, sort, listFilters]);

  const pagination = useClientPagination(
    rows,
    `${selectedBranchId}|${search}|${stockFilter}|${sort}|${JSON.stringify(listFilters)}`,
    10,
  );

  const watchedItems = watch('items');
  const selectedQuantityCount = watchedItems.filter((item) => Number(item.quantity) > 0).length;
  const totalSelectedQuantity = watchedItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);

  useEffect(() => {
    if (inventory.data && !formInitialized.current) {
      reset({
        destinationBranchId: '',
        items: inventory.data.map((item) => ({ product_id: item.product.id, quantity: '' })),
        notes: '',
      });
      formInitialized.current = true;
    }
  }, [inventory.data, reset]);

  const notesText = watch('notes') ?? '';
  const backToEdit = () => {
    if (mutation.isPending || unconfirmed) return;
    requestKey.current = makeIdempotencyKey('send');
    setReview(null);
  };
  // an unconfirmed send is saved on the device (it is offered again here), so leaving loses nothing
  const leaveGuard = useLeaveGuard({
    review: { active: review != null && !unconfirmed, back: backToEdit },
    dirty: !unconfirmed && (watchedItems.some((item) => item.quantity.trim() !== '') || notesText.trim() !== ''),
    busy: mutation.isPending,
  });

  // Every send is saved before it goes out, so an unanswered one survives an app restart and is retried unchanged.
  const sendNow = (payload: SendStockPayload, destinationName: string) => {
    if (mutation.isPending) return;
    if (scope.userId && scope.branchId) {
      usePendingWriteStore.getState().save({
        kind: 'send-stock',
        userId: scope.userId,
        branchId: scope.branchId,
        payload,
        destinationName,
        savedAt: new Date().toISOString(),
      });
    }
    setRecoveryError(null);
    mutation.mutate(payload, {
      onSuccess: (id) => {
        usePendingWriteStore.getState().clear(pendingKey);
        setUnconfirmed(false);
        requestKey.current = makeIdempotencyKey('send');
        leaveGuard.allowLeave();
        showToast(`Transfer sent to ${destinationName}`);
        router.replace({ pathname: '/manager/transfers/[id]', params: { id } } as never);
      },
      onError: (error) => {
        // not answered: keep the saved request and its key, so a retry can never create a second transfer
        if (isUncertainWriteError(error)) {
          setUnconfirmed(true);
          setRecoveryError(TRANSFER_UNCONFIRMED_MESSAGE);
          return;
        }
        // a definite rejection: nothing was sent; forget it, and a new key for a corrected request
        usePendingWriteStore.getState().clear(pendingKey);
        setUnconfirmed(false);
        setRecoveryError(null);
        requestKey.current = makeIdempotencyKey('send');
        if (!review) alertNotice('Transfer not sent', getInventoryErrorMessage(error), 'danger');
      },
    });
  };

  const discardPending = () =>
    confirmAction(
      'Discard this transfer?',
      'Only discard it after checking Transfers. If it was sent, sending it again would move the stock twice.',
      () => {
        usePendingWriteStore.getState().clear(pendingKey);
        setRecoveryError(null);
        setUnconfirmed(false);
      },
      { cancel: 'Keep', confirm: 'Discard', tone: 'danger' },
    );

  const selectedItems = useMemo(
    () =>
      review?.items.flatMap((item) => {
        const quantity = Number(item.quantity);
        const inventoryItem = inventory.data?.find((candidate) => candidate.product.id === item.product_id);
        if (quantity <= 0 || !inventoryItem) return [];
        if (!isValidPieceQuantity(item.quantity)) return [];
        const isNew = !catalogByProductId.has(item.product_id);
        return [{ ...inventoryItem, quantity, quantityText: item.quantity.trim(), isNew }];
      }) ?? [],
    [catalogByProductId, inventory.data, review],
  );

  const selectDestination = (nextBranchId: string) => {
    if (nextBranchId === selectedBranchId) return;
    requestKey.current = makeIdempotencyKey('send');
    setValue('destinationBranchId', nextBranchId, { shouldValidate: true });
    fields.forEach((_field, index) => {
      setValue(`items.${index}.quantity`, '', { shouldValidate: false });
    });
  };

  const onReview = handleSubmit((values) => {
    const invalid = values.items.some((item) => {
      if (!item.quantity.trim()) return false;
      const product = inventory.data?.find((row) => row.product.id === item.product_id)?.product;
      return !product || !isValidPieceQuantity(item.quantity);
    });
    if (invalid) return;
    setReview(values);
  });

  if (branches.isLoading || inventory.isLoading) {
    return <LoadingState label="Preparing stock transfer…" />;
  }
  if (!mainBranch || branches.error || inventory.error) {
    return (
      <Screen backgroundColor="#FFFFFF">
        <ErrorState message="Unable to load Main Branch inventory." />
      </Screen>
    );
  }

  if (review) {
    const destination = destinations.find((branch) => branch.id === review.destinationBranchId);
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']} scroll={false} contentContainerStyle={styles.screen}>
        <View style={styles.layout}>
          <ManagerScreenHeader title="Review Transfer" showBack onBack={unconfirmed ? undefined : backToEdit} />
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            <RouteBanner
              from={{ label: 'Main Branch', isMain: true }}
              to={{ label: destination?.name ?? 'Unknown branch', isMain: false }}
              connectorIcon="paper-plane"
            />

            {selectedItems.map((item) => {
              const insufficient = item.quantity > item.quantity_on_hand;
              return (
                <View key={item.product.id} style={styles.reviewCard}>
                  <View style={styles.reviewTop}>
                    <CategoryIcon category={item.product.product_category} size={36} decorative />
                    <View style={styles.reviewInfo}>
                      <Text style={styles.name} numberOfLines={2}>
                        {item.product.name}
                      </Text>
                      <Text style={styles.sku}>{item.product.sku}</Text>
                    </View>
                    <View style={[styles.sendPill, insufficient && styles.sendPillWarning]}>
                      <Text style={[styles.sendValue, insufficient && styles.sendValueWarning]}>
                        {formatLiveStock(item.quantity, undefined, item.product.stock_unit_code)}
                      </Text>
                      <Text style={styles.sendLabel}>to send</Text>
                    </View>
                  </View>
                  <View style={styles.reviewFooter}>
                    <Text style={styles.available}>Available: {formatLiveStock(item.quantity_on_hand, undefined, item.product.stock_unit_code)}</Text>
                    {insufficient ? <ManagerBadge label="Insufficient stock" tone="danger" /> : null}
                  </View>
                  {item.isNew && item.product.sell_in_pos !== false && item.product.selling_price != null ? (
                    <Text style={styles.body}>
                      New to this branch — initial selling price: {formatMoney(item.product.selling_price)}
                    </Text>
                  ) : null}
                </View>
              );
            })}
            <Controller
              control={control}
              name="notes"
              render={({ field, fieldState }) => (
                <FormField
                  label="Notes (optional)"
                  value={field.value ?? ''}
                  onChangeText={field.onChange}
                  error={fieldState.error?.message}
                  multiline
                  editable={!unconfirmed}
                  labelStyle={styles.fieldLabel}
                  errorStyle={styles.fieldError}
                  accentColor={managerColors.royalBlue}
                  style={styles.fieldInput}
                />
              )}
            />
            {unconfirmed ? (
              <Text style={styles.error}>{TRANSFER_UNCONFIRMED_MESSAGE}</Text>
            ) : mutation.error ? (
              <Text style={styles.error}>{getInventoryErrorMessage(mutation.error)}</Text>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <ActionButtonRow>
              <ManagerActionButton
                label="Back to edit"
                variant="secondary"
                disabled={mutation.isPending || unconfirmed}
                onPress={backToEdit}
              />
              <ManagerActionButton
                label={unconfirmed ? 'Retry' : 'Confirm'}
                icon="checkmark-circle-outline"
                loading={mutation.isPending}
                disabled={
                  // a retry is sent exactly as before: what Main has now must not block it (the first try may have been applied)
                  !unconfirmed &&
                  (selectedItems.length === 0 ||
                    selectedItems.some((item) => item.quantity > item.quantity_on_hand))
                }
                onPress={() =>
                  // a retry sends the saved request exactly as it was (same items, notes and key)
                  unconfirmed && pendingSend
                    ? sendNow(pendingSend.payload, pendingSend.destinationName)
                    : sendNow(
                        {
                          destinationBranchId: review.destinationBranchId,
                          items: selectedItems.map((item) => ({
                            product_id: item.product.id,
                            quantity_sent: item.quantityText,
                          })),
                          notes: getValues('notes')?.trim() || null,
                          idempotencyKey: requestKey.current,
                        },
                        destination?.name ?? 'the branch',
                      )
                }
              />
            </ActionButtonRow>
          </View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor="#FFFFFF" edges={['top']} scroll={false} contentContainerStyle={styles.screen}>
      <View style={styles.layout}>
        <ManagerScreenHeader title="Send Stock" showBack />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {pendingSend ? (
            <UnconfirmedChangeCard
              title="Unconfirmed transfer"
              detail={`To ${pendingSend.destinationName} · ${pendingSend.payload.items.length} ${pendingSend.payload.items.length === 1 ? 'product' : 'products'}`}
              error={recoveryError}
              busy={mutation.isPending}
              onRetry={() => sendNow(pendingSend.payload, pendingSend.destinationName)}
              onDiscard={discardPending}
            />
          ) : null}
          <Text style={styles.label}>Destination branch</Text>
          <View style={styles.branchOptions}>
            {destinations.map((branch) => {
              const selected = branch.id === selectedBranchId;
              return (
                <Pressable
                  key={branch.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  onPress={() => selectDestination(branch.id)}
                  style={({ pressed }) => [
                    styles.branchOption,
                    selected && styles.branchOptionSelected,
                    pressed && styles.branchOptionPressed,
                  ]}
                >
                  {selected ? (
                    <View style={styles.branchOptionCheck}>
                      <Ionicons name="checkmark-circle" size={18} color={managerColors.royalBlue} />
                    </View>
                  ) : null}
                  <View style={[styles.branchOptionIconChip, selected && styles.branchOptionIconChipSelected]}>
                    <Ionicons
                      name="storefront-outline"
                      size={20}
                      color={selected ? '#FFFFFF' : managerColors.royalBlue}
                    />
                  </View>
                  <Text style={[styles.branchOptionLabel, selected && styles.branchOptionLabelSelected]}>
                    {branch.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {formState.errors.destinationBranchId?.message ? (
            <Text style={styles.error}>{formState.errors.destinationBranchId.message}</Text>
          ) : null}
          {selectedBranchId && destinationCatalog.isLoading ? (
            <LoadingState label="Loading destination catalog…" />
          ) : null}
          {destinationCatalog.error ? (
            <ErrorState
              message="Unable to load the destination branch catalog."
              onRetry={() => void destinationCatalog.refetch()}
            />
          ) : null}
          {selectedBranchId &&
          !destinationCatalog.isLoading &&
          !destinationCatalog.error &&
          catalogByProductId.size === 0 ? (
            <Text style={styles.body}>
              New branch. Sent items use the product base price. Change it later in Branch Catalog.
            </Text>
          ) : null}

          {selectedBranchId && !destinationCatalog.isLoading && !destinationCatalog.error ? (
            <>
              <BulkQuantityPicker key={selectedBranchId} rows={rows.flatMap(({item}) => item ? [{id: item.product.id, name: item.product.name, maximum: item.quantity_on_hand, category: item.product.product_category, current: watchedItems.find((row) => row.product_id === item.product.id)?.quantity}] : [])}
            filledCount={watchedItems.filter((row) => String(row.quantity ?? '').trim() !== '').length}
            onClearAll={() => getValues('items').forEach((_row, index) => setValue(`items.${index}.quantity`, '', {shouldDirty: true, shouldValidate: false}))}
            onApply={(values) => getValues('items').forEach((row, index) => {
              const quantity = values.get(row.product_id);
              if (quantity !== undefined) setValue(`items.${index}.quantity`, quantity, {shouldDirty: true, shouldValidate: false});
            })} />
          <View style={styles.searchRow}>
                <View style={styles.searchField}>
                  <SearchInput value={search} onChangeText={setSearch} placeholder="Search name or SKU" />
                </View>
                <FilterIconButton count={countListFilters(listFilters)} onPress={() => setFiltersOpen(true)} />
                <SortIconButton
                  currentLabel={SORT_OPTIONS.find((option) => option.value === sort)?.label}
                  active={sort !== 'name-asc'}
                  onPress={() => setSortOpen(true)}
                />
              </View>
              <FilterChipRow options={STOCK_FILTER_OPTIONS} value={stockFilter} onChange={setStockFilter} />
              <ListFilterSummary
                countText={resultCountText(rows.length, inventory.data?.length)}
                filters={listFilters}
                keys={ALL_LIST_FILTER_KEYS}
                onChange={setListFilters}
              />
              {selectedQuantityCount > 0 ? (
                <Text style={styles.summary}>
                  {`${selectedQuantityCount} product${selectedQuantityCount === 1 ? '' : 's'} to send`}
                </Text>
              ) : null}
            </>
          ) : null}

          {pagination.pageItems.map(({ field, index, item }) => {
            if (!item || !selectedBranchId) return null;
            const catalogEntry = catalogByProductId.get(item.product.id);
            const isNew = !catalogEntry;
            const isInactive = Boolean(catalogEntry && !catalogEntry.is_active);
            return (
              <Controller
                key={field.id}
                control={control}
                name={`items.${index}.quantity`}
                render={({ field: quantity }) => {
                  const currentQty = Number(quantity.value || '0');
                  const safeQty = Number.isFinite(currentQty) ? currentQty : 0;
                  const isFocused = focusedIndex === index;
                  const atMin = safeQty <= 0;
                  const atMax = safeQty >= item.quantity_on_hand;
                  const step = (direction: 1 | -1) => {
                    quantity.onChange(
                      formatHalfStepDisplay(
                        nudgePieceOpsQuantity(
                          safeQty,
                          direction,
                          item.product.stock_unit_code,
                          0,
                          item.quantity_on_hand,
                        ),
                      ),
                    );
                  };
                  return (
                    <View style={[styles.card, safeQty > 0 && styles.cardSelected]}>
                      <View style={styles.cardTop}>
                        <CategoryIcon category={item.product.product_category} size={36} decorative />
                        <View style={styles.cardInfo}>
                          <Text style={styles.name} numberOfLines={2}>
                            {item.product.name}
                          </Text>
                          <Text style={styles.sku}>{item.product.sku}</Text>
                          {isNew ? (
                            <ManagerBadge label="New to this branch" tone="info" />
                          ) : isInactive ? (
                            <ManagerBadge label="Will reactivate" tone="warning" />
                          ) : null}
                        </View>
                        <View style={styles.availablePill}>
                          <Text style={styles.availableText}>
                            <Text style={styles.availableValue}>{formatLiveStock(item.quantity_on_hand, undefined, item.product.stock_unit_code)}</Text>
                            <Text style={styles.availableLabel}> available</Text>
                          </Text>
                        </View>
                      </View>
                      {isNew && safeQty > 0 && item.product.sell_in_pos !== false && item.product.selling_price != null ? (
                        <Text style={styles.body}>
                          New to this branch — initial selling price: {formatMoney(item.product.selling_price)}
                        </Text>
                      ) : null}
                      <View style={styles.qtyRow}>
                        <Text style={styles.qtyCaption}>Qty</Text>
                        <View style={styles.qtyControls}>
                          <View style={[styles.stepperPill, isFocused && styles.stepperPillFocused]}>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`Decrease quantity for ${item.product.name}`}
                              hitSlop={6}
                              disabled={atMin}
                              onPress={() => step(-1)}
                              style={({ pressed }) => [
                                styles.stepperButton,
                                pressed && !atMin && styles.stepperButtonPressed,
                              ]}
                            >
                              <Text style={[styles.stepperSymbol, atMin && styles.stepperSymbolDisabled]}>−</Text>
                            </Pressable>
                            <TextInput
                              accessibilityLabel={`Send quantity for ${item.product.name}`}
                              keyboardType="decimal-pad"
                              value={quantity.value}
                              placeholder="0"
                              placeholderTextColor={managerColors.subtext}
                              maxLength={PIECE_QUANTITY_MAX_LENGTH}
                              selectTextOnFocus
                              underlineColorAndroid="transparent"
                              onFocus={() => setFocusedIndex(index)}
                              onBlur={() => setFocusedIndex((current) => (current === index ? null : current))}
                              onChangeText={(value) => {
                                if (!acceptsPieceOpsQuantityText(value, item.product.stock_unit_code)) return;
                                if (value === '' || value.endsWith('.')) {
                                  quantity.onChange(value);
                                  return;
                                }
                                // Clamp to available stock as the user types, not just via the
                                // stepper/Max button — typing "999" past what's on hand should
                                // settle at the real ceiling instead of staying invalid until review.
                                const numeric = Number(value);
                                quantity.onChange(
                                  numeric > item.quantity_on_hand
                                    ? formatHalfStepDisplay(item.quantity_on_hand)
                                    : value,
                                );
                              }}
                              style={[styles.stepperInput, { width: quantityBoxWidth(quantity.value, { min: 40, fontSize: 17 }) }]}
                            />
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`Increase quantity for ${item.product.name}`}
                              hitSlop={6}
                              disabled={atMax}
                              onPress={() => step(1)}
                              style={({ pressed }) => [
                                styles.stepperButton,
                                pressed && !atMax && styles.stepperButtonPressed,
                              ]}
                            >
                              <Text style={[styles.stepperSymbol, atMax && styles.stepperSymbolDisabled]}>+</Text>
                            </Pressable>
                          </View>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Send all ${item.quantity_on_hand} available`}
                            disabled={atMax}
                            onPress={() =>
                              quantity.onChange(formatHalfStepDisplay(item.quantity_on_hand))
                            }
                            style={({ pressed }) => [
                              styles.maxButton,
                              atMax && styles.maxButtonDisabled,
                              pressed && !atMax && styles.maxButtonPressed,
                            ]}
                          >
                            <Text style={[styles.maxButtonText, atMax && styles.maxButtonTextDisabled]}>Max</Text>
                          </Pressable>
                        </View>
                      </View>
                    </View>
                  );
                }}
              />
            );
          })}

          {selectedBranchId && pagination.pageItems.length === 0 && (search.trim() || countListFilters(listFilters) > 0) ? (
            <EmptyState {...listFilterEmptyMessage(Boolean(search.trim()))} />
          ) : null}

          {pagination.showPagination ? (
            <View style={styles.pager}>
              <Pagination page={pagination.page} totalPages={pagination.totalPages} onPageChange={pagination.setPage} />
            </View>
          ) : null}

          {formState.errors.items?.root?.message ? (
            <Text style={styles.error}>{formState.errors.items.root.message}</Text>
          ) : null}
        </ScrollView>

        <View style={styles.footer}>
          {selectedQuantityCount > 0 ? (
            <View style={styles.stickySummary}>
              <View style={styles.stickySummaryItem}>
                <Text style={styles.stickySummaryValue}>{selectedQuantityCount}</Text>
                <Text style={styles.stickySummaryLabel}>
                  {selectedQuantityCount === 1 ? 'product' : 'products'}
                </Text>
              </View>
              <View style={styles.stickySummaryDivider} />
              <View style={styles.stickySummaryItem}>
                <Text style={styles.stickySummaryValue}>{`${selectedItems.length} stock items`}</Text>
                <Text style={styles.stickySummaryLabel}>selected stock items</Text>
              </View>
            </View>
          ) : null}
          <ManagerActionButton
            label="Review transfer"
            disabled={
              // one unconfirmed transfer at a time: a new send waits until the last one is answered or discarded
              Boolean(pendingSend) ||
              !selectedBranchId ||
              destinationCatalog.isLoading ||
              Boolean(destinationCatalog.error)
            }
            onPress={onReview}
          />
        </View>
      </View>

      <ListFiltersSheet
        visible={filtersOpen}
        filters={listFilters}
        keys={ALL_LIST_FILTER_KEYS}
        onChange={setListFilters}
        onClose={() => setFiltersOpen(false)}
      />
      <ManagerBottomSheet visible={sortOpen} title="Sort" onClose={() => setSortOpen(false)}>
        <View style={styles.sortList}>
          {SORT_OPTIONS.map((option) => {
            const isSelected = option.value === sort;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  setSort(option.value);
                  setSortOpen(false);
                }}
                style={({ pressed }) => [
                  styles.sortRow,
                  isSelected && styles.sortRowSelected,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.sortRowLabel, isSelected && styles.sortRowLabelSelected]}>
                  {option.label}
                </Text>
                {isSelected ? <Ionicons name="checkmark" size={20} color={managerColors.royalBlue} /> : null}
              </Pressable>
            );
          })}
        </View>
      </ManagerBottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, padding: 0, gap: 0 },
  layout: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: {
    padding: 20,
    gap: 12,
    paddingBottom: 20,
  },
  label: { color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 13, marginBottom: -2 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  searchField: { flex: 1 },
  pressed: { opacity: 0.75 },
  summary: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13 },
  pager: { alignItems: 'center', paddingTop: 4 },
  sortList: { gap: 8, paddingBottom: 8 },
  sortRow: {
    minHeight: 52,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sortRowSelected: { borderColor: managerColors.royalBlue, backgroundColor: '#EAF0FB' },
  sortRowLabel: { color: managerColors.ink, fontFamily: 'Inter_500Medium', fontSize: 15, flex: 1 },
  sortRowLabelSelected: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold' },
  branchOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  branchOption: {
    flexBasis: '47%',
    flexGrow: 1,
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 16,
  },
  branchOptionSelected: { borderColor: managerColors.royalBlue, backgroundColor: '#F4F7FE' },
  branchOptionPressed: { opacity: 0.8 },
  branchOptionCheck: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 9,
  },
  branchOptionIconChip: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#DCE8FC',
  },
  branchOptionIconChipSelected: { backgroundColor: managerColors.royalBlue },
  branchOptionLabel: { color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  branchOptionLabelSelected: { color: managerColors.royalBlue },
  body: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  card: {
    backgroundColor: '#FFFFFF',
    borderColor: managerColors.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 12,
    shadowColor: '#0A1224',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 1,
  },
  cardSelected: { borderColor: managerColors.royalBlue, backgroundColor: '#F8FAFE' },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  cardInfo: { flex: 1, minWidth: 0, gap: 2 },
  name: { color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 15 },
  sku: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 12.5 },
  availablePill: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: managerColors.cardSurface,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  availableText: { fontSize: 13 },
  availableValue: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold', fontSize: 15 },
  availableLabel: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 12 },
  qtyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    paddingTop: 12,
    gap: 12,
  },
  qtyCaption: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13 },
  qtyControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepperPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 40,
    borderWidth: 1.5,
    borderColor: managerColors.cardBorder,
    borderRadius: 10,
    backgroundColor: managerColors.cardSurface,
    overflow: 'hidden',
  },
  stepperPillFocused: {
    borderColor: managerColors.royalBlue,
    backgroundColor: '#FFFFFF',
  },
  stepperButton: { width: 32, height: 40, alignItems: 'center', justifyContent: 'center' },
  stepperButtonPressed: { backgroundColor: '#E4E9F2' },
  stepperSymbol: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 17, lineHeight: 20 },
  stepperSymbolDisabled: { color: managerColors.cardBorder },
  stepperInput: {
    width: 40,
    height: 40,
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
  maxButton: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#EAF0FB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  maxButtonPressed: { opacity: 0.7 },
  maxButtonDisabled: { backgroundColor: managerColors.cardSurface },
  maxButtonText: { color: managerColors.royalBlue, fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  maxButtonTextDisabled: { color: managerColors.cardBorder },
  reviewCard: {
    backgroundColor: '#FFFFFF',
    borderColor: managerColors.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 12,
    shadowColor: '#0A1224',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 10,
    elevation: 1,
  },
  reviewTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  reviewInfo: { flex: 1, minWidth: 0, gap: 2 },
  sendPill: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EAF0FB',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minWidth: 76,
  },
  sendPillWarning: { backgroundColor: '#FEE2E2' },
  sendValue: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold', fontSize: 18 },
  sendValueWarning: { color: '#B91C1C' },
  sendLabel: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 11 },
  reviewFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    paddingTop: 10,
    gap: 12,
  },
  available: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13 },
  error: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20 },
  fieldLabel: { fontFamily: 'Inter_600SemiBold', color: managerColors.ink },
  fieldInput: { fontFamily: 'Inter_400Regular' },
  fieldError: { fontFamily: 'Inter_500Medium' },
  footer: {
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 10,
  },
  stickySummary: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EAF0FB',
    borderRadius: 12,
    paddingVertical: 10,
  },
  stickySummaryItem: { flex: 1, alignItems: 'center', gap: 1 },
  stickySummaryValue: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold', fontSize: 17 },
  stickySummaryLabel: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 11.5 },
  stickySummaryDivider: { width: 1, height: 28, backgroundColor: '#C7D6F2' },
});
