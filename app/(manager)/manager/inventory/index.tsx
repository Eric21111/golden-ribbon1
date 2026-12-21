import Ionicons from '@react-native-vector-icons/ionicons';
import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { ConstrainedWidth } from '@/components/ConstrainedWidth';
import { Pagination } from '@/components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '@/components/dashboard/ManagerFeedback';
import { Screen } from '@/components/Screen';
import { FilterChipRow } from '@/components/dashboard/FilterChipRow';
import { ListRowCard } from '@/components/dashboard/ListRowCard';
import { ActionButtonRow } from '@/components/dashboard/ActionButtonRow';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerBadge, type ManagerBadgeTone } from '@/components/dashboard/ManagerBadge';
import { ManagerBottomSheet as BottomSheet } from '@/components/dashboard/ManagerBottomSheet';
import { ManagerScreenHeader } from '@/components/dashboard/ManagerScreenHeader';
import { SearchInput } from '@/components/dashboard/SearchInput';
import { SummaryCard } from '@/components/dashboard/SummaryCard';
import { managerColors } from '@/components/dashboard/theme';
import { FilterIconButton, SortIconButton } from '@/components/dashboard/ToolbarIconButtons';
import { useAuth } from '@/features/auth/AuthProvider';
import { isMainBranchManager } from '@/features/auth/roles';
import {
  filterEmptyMessage,
  getStockStatus,
  matchesStockFilter,
  type StockFilter,
} from '@/features/inventory/inventoryStatus';
import { CategoryGroupHeading } from '@/features/products/CategoryGroupHeading';
import { CategoryIcon } from '@/features/products/CategoryIcon';
import { buildListRows, groupByCategory, groupCounts } from '@/features/products/categoryGroups';
import { MainInventoryWasteSheet } from '@/features/inventory/MainInventoryWasteSheet';
import { PendingMainWasteCards } from '@/features/inventory/PendingMainWasteCards';
import { MainStockDetails } from '@/features/inventory/MainStockDetails';
import { buildStockSetup } from '@/features/inventory/sharedStock';
import { useStockSetupData } from '@/hooks/useStockSetup';
import { categoryRowProps } from '@/features/products/productCategoryIndicator';
import { ListFilterSummary, ListFiltersSheet } from '@/features/products/ProductFilterControls';
import {
  DEFAULT_LIST_FILTERS,
  countListFilters,
  listFilterEmptyMessage,
  matchesListFilters,
  productSearchText,
  type ListFilterKey,
  type ListFilters,
} from '@/features/products/listFilters';
import { CATEGORY_FILTER_CHOICES, resultCountText } from '@/features/products/productFilters';
import { useBranches } from '@/hooks/useBranches';
import { useClientPagination } from '@/hooks/useClientPagination';
import { useInventory } from '@/hooks/useInventory';
import { getErrorMessage } from '@/lib/errors';
import { formatDate, formatLiveStock, formatMoney } from '@/lib/format';
import type { InventoryItem } from '@/types/models';

const badgeToneForStatus: Record<ReturnType<typeof getStockStatus>, ManagerBadgeTone> = {
  in_stock: 'success',
  low: 'warning',
  out: 'danger',
  not_set: 'neutral',
};

function stockPillLabel(item: InventoryItem): string {
  const status = getStockStatus(item);
  if (status === 'out') return 'Out of stock';
  if (status === 'not_set') return 'Not set';
  return formatLiveStock(item.quantity_on_hand, undefined, item.product.stock_unit_code);
}

function onHandLabel(item: InventoryItem): string {
  return formatLiveStock(item.quantity_on_hand, undefined, item.product.stock_unit_code);
}

type SortOption = 'name-asc' | 'name-desc' | 'qty-desc' | 'qty-asc';

const SORT_OPTIONS: Array<{ label: string; value: SortOption }> = [
  { label: 'Name (A–Z)', value: 'name-asc' },
  { label: 'Name (Z–A)', value: 'name-desc' },
  { label: 'Quantity (High to Low)', value: 'qty-desc' },
  { label: 'Quantity (Low to High)', value: 'qty-asc' },
];

// Category is shown as full-name quick chips under Search; Stock status lives alongside POS/Returns in the funnel sheet.
const INVENTORY_FILTER_KEYS: ListFilterKey[] = ['pos', 'returns'];

const CATEGORY_CHIPS = CATEGORY_FILTER_CHOICES.map((choice) => ({
  ...choice,
  leading: choice.value === 'all' ? undefined : <CategoryIcon category={choice.value} size={18} decorative />,
}));

export default function ManagerInventoryScreen() {
  const { profile } = useAuth();
  const isMain = isMainBranchManager(profile);
  const branches = useBranches();
  const mainBranch = branches.data?.find((b) => b.is_main_branch);
  const branch = isMain ? mainBranch : profile?.branch;
  const query = useInventory(branch, !isMain);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StockFilter>('all');
  const [sort, setSort] = useState<SortOption>('name-asc');
  const [listFilters, setListFilters] = useState<ListFilters>(DEFAULT_LIST_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [selected, setSelected] = useState<InventoryItem | null>(null);
  const [wasteItem, setWasteItem] = useState<InventoryItem | null>(null);
  // names for the recipe lines (every product Main lists) and the selling branches for the price lines
  const productNames = useMemo(() => new Map((query.data ?? []).map((entry) => [entry.product.id, entry.product.name])), [query.data]);
  const nameOf = useCallback((productId: string) => productNames.get(productId) ?? 'Unknown item', [productNames]);
  // which products have no stock of their own (their sales take only from other products): the same rule Opening stock uses
  const stockSetupData = useStockSetupData();
  const stockSetup = useMemo(
    () => (query.data && stockSetupData.data ? buildStockSetup({ products: query.data.map((entry) => entry.product), ...stockSetupData.data }) : null),
    [query.data, stockSetupData.data],
  );
  // A product with no stock of its own is not "Not set": there is nothing to count for it (see Opening stock)
  const pillFor = (item: InventoryItem): { label: string; tone: ManagerBadgeTone } =>
    stockSetup?.shared.has(item.product.id) && getStockStatus(item) === 'not_set'
      ? { label: 'Shared stock', tone: 'neutral' }
      : { label: stockPillLabel(item), tone: badgeToneForStatus[getStockStatus(item)] };
  const sellingBranches = useMemo(
    () => (branches.data ?? []).filter((entry) => entry.is_active && !entry.is_main_branch).map((entry) => ({ id: entry.id, name: entry.name })),
    [branches.data],
  );

  const filtered = useMemo(() => {
    const items = query.data ?? [];
    const term = search.trim().toLowerCase();
    const rows = items.filter((item) => {
      if (!matchesStockFilter(item, filter)) return false;
      if (filter === 'not_set' && stockSetup?.shared.has(item.product.id)) return false;
      if (!matchesListFilters(item.product, listFilters)) return false;
      if (!term) return true;
      return productSearchText(item.product).includes(term);
    });
    const sorted = [...rows].sort((a, b) => {
      switch (sort) {
        case 'name-desc':
          return b.product.name.localeCompare(a.product.name);
        case 'qty-desc':
          return b.quantity_on_hand - a.quantity_on_hand;
        case 'qty-asc':
          return a.quantity_on_hand - b.quantity_on_hand;
        default:
          return a.product.name.localeCompare(b.product.name);
      }
    });
    // grouped by category in a fixed order; the sort above applies inside each group
    return groupByCategory(sorted, (item) => item.product);
  }, [query.data, filter, search, sort, listFilters]);
  const counts = useMemo(() => groupCounts(filtered, (item) => item.product), [filtered]);

  const pagination = useClientPagination(filtered, `${search}|${filter}|${sort}|${JSON.stringify(listFilters)}`, 10);

  // a heading in front of each category on the page; none while one category is picked (it would say the same everywhere)
  const listRows = useMemo(
    () => buildListRows(pagination.pageItems, counts, listFilters.category === 'all', (item) => item.product),
    [pagination.pageItems, counts, listFilters.category],
  );

  const filterOptions = useMemo(() => {
    const base: Array<{ label: string; value: StockFilter }> = [
      { label: 'All', value: 'all' },
      { label: 'In stock', value: 'in_stock' },
      { label: 'Low', value: 'low' },
      { label: 'Out', value: 'out' },
    ];
    if (isMain) base.push({ label: 'Not set', value: 'not_set' });
    return base;
  }, [isMain]);

  const stockFilter = useMemo(
    () => ({
      title: 'Stock',
      options: filterOptions,
      value: filter,
      onChange: (value: string) => setFilter(value as StockFilter),
    }),
    [filterOptions, filter],
  );

  const funnelFilterCount = countListFilters(listFilters, INVENTORY_FILTER_KEYS) + (filter !== 'all' ? 1 : 0);
  const listFiltersOn = funnelFilterCount > 0 || listFilters.category !== 'all';
  const empty =
    listFilters.category !== 'all' || countListFilters(listFilters, INVENTORY_FILTER_KEYS) > 0
      ? listFilterEmptyMessage(Boolean(search.trim()))
      : filter === 'all' && !search.trim()
      ? {
          title: isMain ? 'No inventory found' : 'No inventory initialized',
          message: isMain ? 'Add products, then restock.' : 'Received products will appear here.',
        }
      : filterEmptyMessage(filter, Boolean(search.trim()));

  const title = isMain ? 'Main Inventory' : 'Inventory';
  const subtitle = isMain ? 'Main Branch' : (branch?.name ?? 'Assigned branch unavailable');

  if (isMain && branches.isLoading && !branches.data) {
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']} scroll={false} contentContainerStyle={styles.screenContent}>
        <ManagerScreenHeader title={title} subtitle="Main Branch" />
        <LoadingState label="Loading inventory…" />
      </Screen>
    );
  }

  if (isMain && branches.error) {
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']} scroll={false} contentContainerStyle={styles.screenContent}>
        <ManagerScreenHeader title={title} subtitle="Main Branch" />
        <ErrorState message={getErrorMessage(branches.error)} onRetry={() => void branches.refetch()} />
      </Screen>
    );
  }

  if (!branch) {
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']} scroll={false} contentContainerStyle={styles.screenContent}>
        <ManagerScreenHeader title={title} subtitle="Assigned branch unavailable" />
        <EmptyState
          title={isMain ? 'No Main Branch' : 'No assigned branch'}
          message={
            isMain
              ? 'Mark one active branch as the Main Branch first.'
              : 'Ask a Main Branch Manager to assign you to a branch.'
          }
        />
      </Screen>
    );
  }

  const refresh = () => {
    if (isMain) void branches.refetch();
    void query.refetch();
  };
  const refreshing = query.isRefetching || (isMain && branches.isRefetching);

  return (
    <Screen backgroundColor="#FFFFFF" edges={['top']} scroll={false} contentContainerStyle={styles.screenContent}>
      <ManagerScreenHeader title={title} subtitle={subtitle} />

      <ConstrainedWidth style={styles.column}>
        {/* waste that was sent but never confirmed (also from before an app restart), Main only */}
        {isMain ? <PendingMainWasteCards /> : null}
        <View style={styles.filters}>
          <View style={styles.searchRow}>
            <View style={styles.searchField}>
              <SearchInput value={search} onChangeText={setSearch} placeholder="Search name or SKU" />
            </View>
            <FilterIconButton count={funnelFilterCount} onPress={() => setFiltersOpen(true)} />
            <SortIconButton
              currentLabel={SORT_OPTIONS.find((option) => option.value === sort)?.label}
              active={sort !== 'name-asc'}
              onPress={() => setSortOpen(true)}
            />
          </View>
          <FilterChipRow
            options={CATEGORY_CHIPS}
            value={listFilters.category}
            onChange={(category) => setListFilters({ ...listFilters, category })}
            bleed={20}
            keepSelectedVisible
          />
        </View>

        {query.error ? (
          <ErrorState message={getErrorMessage(query.error)} onRetry={() => void query.refetch()} />
        ) : query.isLoading && !query.data ? (
          <LoadingState label="Loading inventory…" />
        ) : (
          <>
            {funnelFilterCount > 0 ? (
              <ListFilterSummary
                countText={resultCountText(filtered.length, query.data?.length)}
                filters={listFilters}
                keys={INVENTORY_FILTER_KEYS}
                extra={stockFilter}
                onChange={setListFilters}
              />
            ) : (
              <Text style={styles.resultsCount}>
                {listFiltersOn
                  ? resultCountText(filtered.length, query.data?.length)
                  : `${filtered.length} ${filtered.length === 1 ? 'product' : 'products'}`}
              </Text>
            )}
            <FlatList
              data={listRows}
              keyExtractor={(row) => row.key}
              contentContainerStyle={styles.listContent}
              refreshControl={<RefreshControl refreshing={Boolean(refreshing)} onRefresh={refresh} tintColor={managerColors.royalBlue} />}
              ItemSeparatorComponent={({ leadingItem }) => <View style={leadingItem.type === 'header' ? styles.separatorAfterHeading : styles.separator} />}
              ListEmptyComponent={<EmptyState title={empty.title} message={empty.message} />}
              ListFooterComponent={
                pagination.showPagination ? (
                  <View style={styles.pager}>
                    <Pagination
                      page={pagination.page}
                      totalPages={pagination.totalPages}
                      onPageChange={pagination.setPage}
                    />
                  </View>
                ) : null
              }
              renderItem={({ item: row }) => {
                if (row.type === 'header') return <CategoryGroupHeading title={row.title} count={row.count} />;
                const item = row.item;
                const status = getStockStatus(item);
                return (
                  <ListRowCard
                    {...categoryRowProps(item.product.product_category)}
                    title={item.product.name}
                    subtitle={`${item.product.sku}${
                      !isMain && !item.branch_product?.is_active
                        ? ' · Not carried (return only)'
                        : ''
                    }`}
                    subtitleTag
                    trailing={
                      <ManagerBadge label={pillFor(item).label} tone={pillFor(item).tone} size="md" />
                    }
                    onPress={() => setSelected(item)}
                  />
                );
              }}
            />
          </>
        )}

        <View style={styles.footer}>
          {isMain ? (
            <ActionButtonRow>
              <ManagerActionButton
                label="Send stock"
                icon="paper-plane-outline"
                onPress={() => router.push('/manager/transfers/create' as never)}
              />
              <ManagerActionButton
                label="Restock"
                variant="secondary"
                onPress={() => router.push('/manager/inventory/setup' as never)}
              />
            </ActionButtonRow>
          ) : (
            <ManagerActionButton
              label="View returns"
              icon="return-up-back-outline"
              onPress={() => router.push('/manager/returns')}
            />
          )}
        </View>
      </ConstrainedWidth>

      <BottomSheet visible={selected != null} title="Stock details" scroll onClose={() => setSelected(null)}>
        {selected ? (
          <View style={styles.detail}>
            <ListRowCard
              {...categoryRowProps(selected.product.product_category)}
              title={selected.product.name}
              subtitle={`${selected.product.sku}${
                !isMain && !selected.branch_product?.is_active
                  ? ' · Not carried (return only)'
                  : ''
              }`}
              subtitleTag
              trailing={
                <ManagerBadge
                  label={pillFor(selected).label}
                  tone={pillFor(selected).tone}
                  size="md"
                />
              }
            />
            {isMain ? (
              <MainStockDetails
                key={selected.product.id}
                item={selected}
                sellingBranches={sellingBranches}
                nameOf={nameOf}
                onSend={() => {
                  setSelected(null);
                  router.push('/manager/transfers/create' as never);
                }}
                onWaste={() => {
                  const current = selected;
                  setSelected(null);
                  setWasteItem(current);
                }}
                sharedSources={stockSetup?.sources.get(selected.product.id) ?? null}
                setupReady={!stockSetupData.isLoading}
                onOpening={() => {
                  const productId = selected.product.id;
                  setSelected(null);
                  // Opening stock opens on this product
                  router.push({ pathname: '/manager/inventory/setup', params: { product: productId } } as never);
                }}
                // a product that takes its stock from another one (Extra Rice -> Rice): show that product's stock instead
                onOpenProduct={(productId) => {
                  const target = (query.data ?? []).find((entry) => entry.product.id === productId);
                  if (target) setSelected(target);
                }}
              />
            ) : (
              <>
                <SummaryCard
                  rows={[
                    { label: 'On hand', value: onHandLabel(selected), emphasis: true },
                    {
                      label: 'Branch price',
                      value: selected.branch_product ? formatMoney(selected.branch_product.selling_price) : 'Not assigned',
                    },
                    {
                      label: 'Last updated',
                      value: selected.updated_at ? formatDate(selected.updated_at) : 'Not initialized',
                    },
                  ]}
                />
                <ManagerActionButton
                  label="View returns"
                  icon="return-up-back-outline"
                  onPress={() => {
                    setSelected(null);
                    router.push('/manager/returns');
                  }}
                />
              </>
            )}
          </View>
        ) : null}
      </BottomSheet>

      <MainInventoryWasteSheet item={wasteItem} onClose={() => setWasteItem(null)} />

      <ListFiltersSheet
        visible={filtersOpen}
        filters={listFilters}
        keys={INVENTORY_FILTER_KEYS}
        extra={stockFilter}
        onChange={setListFilters}
        onClose={() => setFiltersOpen(false)}
      />
      <BottomSheet visible={sortOpen} title="Sort" onClose={() => setSortOpen(false)}>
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
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screenContent: { flexGrow: 1, padding: 0, gap: 0 },
  column: { flex: 1, paddingHorizontal: 20, paddingTop: 16 },
  filters: { gap: 12, marginBottom: 14 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  searchField: { flex: 1 },
  pressed: { opacity: 0.75 },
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
  resultsCount: {
    color: managerColors.subtext,
    fontFamily: 'Inter_500Medium',
    fontSize: 12,
    marginBottom: 10,
  },
  listContent: { paddingBottom: 12, flexGrow: 1 },
  separator: { height: 12 },
  separatorAfterHeading: { height: 8 },
  pager: { alignItems: 'center', gap: 4, paddingTop: 8 },
  footer: {
    marginHorizontal: -20,
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
    gap: 10,
    shadowColor: '#0A1224',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 4,
  },
  detail: { gap: 14, paddingBottom: 8 },
});
