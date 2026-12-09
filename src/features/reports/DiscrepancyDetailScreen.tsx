import { StockUnitHint } from '@/components/StockUnitHint';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ConstrainedWidth } from '@/components/ConstrainedWidth';
import { FilterDropdown } from '@/components/FilterDropdown';
import { FormField } from '@/components/FormField';
import { Screen } from '@/components/Screen';
import { ListRowCard } from '@/components/dashboard/ListRowCard';
import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { ManagerBadge } from '@/components/dashboard/ManagerBadge';
import { ErrorState, LoadingState } from '@/components/dashboard/ManagerFeedback';
import { ManagerScreenHeader } from '@/components/dashboard/ManagerScreenHeader';
import { SummaryCard } from '@/components/dashboard/SummaryCard';
import { managerColors } from '@/components/dashboard/theme';
import { alertNotice, confirmAction } from '@/lib/confirmAction';
import { useAuth } from '@/features/auth/AuthProvider';
import { isMainBranchManager } from '@/features/auth/roles';
import { getInventoryErrorMessage, isUncertainWriteError } from '@/lib/errors';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { showToast } from '@/lib/toast';
import { formatDate } from '@/lib/format';
import { formatEraStockQuantity } from '@/lib/stockUnitEra';
import { queryKeys } from '@/lib/queryKeys';
import {
  getReturnDiscrepancy,
  getTransferDiscrepancy,
  resolveReturnDiscrepancy,
  resolveTransferDiscrepancy,
  type DiscrepancyKind,
} from '@/services/discrepancyService';
import { getEggHalfUnitCutoverAt } from '@/services/stockUnitCutoverService';
import type { DiscrepancyResolutionReason } from '@/types/models';

const REASON_OPTIONS: Array<{ label: string; value: DiscrepancyResolutionReason | '' }> = [
  { label: 'Select a reason', value: '' },
  { label: 'Confirmed shortage', value: 'confirmed_shortage' },
  { label: 'Confirmed excess', value: 'confirmed_excess' },
  { label: 'Counting error', value: 'counting_error' },
  { label: 'Encoding error', value: 'encoding_error' },
  { label: 'Transfer handling issue', value: 'transfer_handling_issue' },
  { label: 'Return handling issue', value: 'return_handling_issue' },
  { label: 'Other', value: 'other' },
];

const RESOLVE_UNCONFIRMED_MESSAGE = "Couldn't confirm the resolution. Check your connection, then tap Resolve again. It is never resolved twice.";

function reasonLabel(reason: string | null): string {
  return REASON_OPTIONS.find((option) => option.value === reason)?.label ?? reason ?? '—';
}

export function DiscrepancyDetailScreen({ kind, id }: { kind: DiscrepancyKind; id: string }) {
  const { profile } = useAuth();
  const canResolve = isMainBranchManager(profile);
  const client = useQueryClient();
  const [reason, setReason] = useState<DiscrepancyResolutionReason | ''>('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');

  const returnQuery = useQuery({
    queryKey: ['discrepancy-detail', 'return', id],
    queryFn: () => getReturnDiscrepancy(id),
    enabled: Boolean(id) && kind === 'return',
  });
  const transferQuery = useQuery({
    queryKey: ['discrepancy-detail', 'transfer', id],
    queryFn: () => getTransferDiscrepancy(id),
    enabled: Boolean(id) && kind === 'transfer',
  });
  const cutoverQuery = useQuery({
    queryKey: ['egg-half-unit-cutover-at'],
    queryFn: getEggHalfUnitCutoverAt,
    staleTime: 60_000,
  });
  const query = kind === 'return' ? returnQuery : transferQuery;

  const mutation = useMutation({
    mutationFn: async () => {
      if (!reason) throw new Error('Select a resolution reason.');
      if (reason === 'other' && !note.trim()) throw new Error('Enter a note for this resolution.');
      const trimmed = note.trim() || null;
      return kind === 'return'
        ? resolveReturnDiscrepancy(id, reason, trimmed)
        : resolveTransferDiscrepancy(id, reason, trimmed);
    },
    onSuccess: async () => {
      setFormError('');
      showToast('Discrepancy resolved');
      await Promise.all([
        query.refetch(),
        client.invalidateQueries({ queryKey: ['reports'] }),
        client.invalidateQueries({ queryKey: ['reports', 'inventory-reconciliation'] }),
        client.invalidateQueries({ queryKey: ['return-discrepancies'] }),
        client.invalidateQueries({ queryKey: queryKeys.ownerDashboard }),
        client.invalidateQueries({ queryKey: queryKeys.managerDashboard }),
        client.invalidateQueries({ queryKey: ['stock-returns'] }),
        client.invalidateQueries({ queryKey: ['stock-transfers'] }),
      ]);
    },
    // no answer: it may already be resolved; the page is reloaded and a second Resolve is refused by the server, never doubled
    onError: (failure) => {
      if (isUncertainWriteError(failure)) {
        setFormError(RESOLVE_UNCONFIRMED_MESSAGE);
        void query.refetch();
      } else setFormError(getInventoryErrorMessage(failure));
    },
  });

  // Header back / Android back with a reason or note chosen on an open discrepancy: ask before it is lost
  const openForResolve = canResolve && (query.data?.status ?? 'open') === 'open';
  useLeaveGuard({ dirty: openForResolve && (reason !== '' || note.trim() !== ''), busy: mutation.isPending });

  // Resolving closes the discrepancy for good: check the form inline first, then ask once.
  const requestResolve = () => {
    if (mutation.isPending) return;
    if (!reason) {
      setFormError('Select a resolution reason.');
      return;
    }
    if (reason === 'other' && !note.trim()) {
      setFormError('Enter a note for this resolution.');
      return;
    }
    setFormError('');
    confirmAction(
      'Resolve discrepancy?',
      'This closes the discrepancy with the reason you chose. It can’t be reopened.',
      () => mutation.mutate(),
      { cancel: 'Cancel', confirm: 'Resolve', tone: 'warning' },
    );
  };

  if (kind !== 'return' && kind !== 'transfer') {
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']} contentContainerStyle={styles.screenContent}>
        <ManagerScreenHeader title="Discrepancy" showBack />
        <ErrorState message="This discrepancy is no longer available." />
      </Screen>
    );
  }

  if (query.isLoading) {
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']} contentContainerStyle={styles.screenContent}>
        <ManagerScreenHeader title="Discrepancy Details" showBack />
        <LoadingState label="Loading discrepancy…" />
      </Screen>
    );
  }

  if (query.error || !query.data) {
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']} contentContainerStyle={styles.screenContent}>
        <ManagerScreenHeader title="Discrepancy Details" showBack />
        <ErrorState
          message="This discrepancy is no longer available."
          onRetry={() => void query.refetch()}
        />
      </Screen>
    );
  }

  const row = query.data;
  const isMissing = row.discrepancy_type === 'missing';
  const status = row.status ?? 'open';
  const isReturn = kind === 'return';
  const returnRow = isReturn && 'stock_return' in row ? row : null;
  const transferRow = !isReturn && 'stock_transfer' in row ? row : null;
  const productName = row.product?.name ?? 'Product';
  const eraOpts = {
    occurredAt: row.created_at,
    cutoverAt: cutoverQuery.data ?? null,
    cutoverKnown: cutoverQuery.isSuccess,
  };
  const expectedLabel = formatEraStockQuantity(row.quantity_expected, row.stock_unit_code, eraOpts);
  const receivedLabel = formatEraStockQuantity(row.quantity_received, row.stock_unit_code, eraOpts);
  const differenceAbs = Math.abs(Number(row.difference));
  const differenceLabel = formatEraStockQuantity(differenceAbs, row.stock_unit_code, eraOpts);
  const differenceTone = isMissing ? styles.diffMissing : styles.diffExcess;
  const showResolve = canResolve && status === 'open';

  return (
    <Screen
      backgroundColor="#FFFFFF"
      edges={['top']}
      scroll={false}
      contentContainerStyle={styles.screenContent}
    >
      <ManagerScreenHeader
        title={productName}
        subtitle={isReturn ? 'Return discrepancy' : 'Transfer discrepancy'}
        badge={
          <ManagerBadge
            label={status === 'resolved' ? 'Resolved' : 'Open'}
            tone={status === 'resolved' ? 'success' : 'warning'}
          />
        }
        showBack
      />
      <ConstrainedWidth fill style={styles.body}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.column}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.hero}>
            <View style={styles.heroItem}>
              <Text style={styles.heroLabel}>{isReturn ? 'Expected' : 'Sent'}</Text>
              <Text style={styles.heroValue}>{expectedLabel}</Text>
            </View>
            <View style={styles.heroDivider} />
            <View style={styles.heroItem}>
              <Text style={styles.heroLabel}>Received</Text>
              <Text style={styles.heroValue}>{receivedLabel}</Text>
            </View>
            <View style={styles.heroDivider} />
            <View style={styles.heroItem}>
              <Text style={styles.heroLabel}>{isMissing ? 'Missing' : 'Excess'}</Text>
              <Text style={[styles.heroValue, differenceTone]}>{differenceLabel}</Text>
            </View>
          </View>
          <StockUnitHint code={row.stock_unit_code} />

          <SummaryCard
            rows={[
              ...(isReturn
                ? [
                    {
                      label: 'Selling branch',
                      value: returnRow?.stock_return?.from_branch_name ?? '—',
                      icon: 'storefront-outline' as const,
                    },
                    {
                      label: 'Return',
                      value: returnRow?.stock_return?.return_number ?? '—',
                      icon: 'return-up-back-outline' as const,
                    },
                  ]
                : [
                    {
                      label: 'Source',
                      value: transferRow?.stock_transfer?.from_branch?.name ?? '—',
                      icon: 'paper-plane-outline' as const,
                    },
                    {
                      label: 'Destination',
                      value: transferRow?.stock_transfer?.to_branch?.name ?? '—',
                      icon: 'storefront-outline' as const,
                    },
                    {
                      label: 'Transfer',
                      value: transferRow?.stock_transfer?.transfer_number ?? '—',
                      icon: 'swap-horizontal-outline' as const,
                    },
                  ]),
              { label: 'Recorded', value: formatDate(row.created_at), icon: 'time-outline' },
              ...(row.notes ? [{ label: 'Receive note', value: row.notes, icon: 'document-text-outline' as const }] : []),
            ]}
          />

          {status === 'resolved' ? (
            <ListRowCard
              title="Resolution"
              subtitle={reasonLabel(row.resolution_reason)}
              meta={`Resolved ${formatDate(row.resolved_at)}${row.resolution_note ? ` · ${row.resolution_note}` : ''}`}
            />
          ) : null}

          {showResolve ? (
            <View style={styles.resolveCard}>
              <View style={styles.sectionHeading}>
                <Text style={styles.sectionTitle}>RESOLVE</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Resolve discrepancy help"
                  hitSlop={10}
                  onPress={() =>
                    alertNotice(
                      'Resolve discrepancy',
                      'Resolving records the investigation only. Inventory and original quantities stay unchanged.',
                    )
                  }
                  style={({ pressed }) => [styles.infoHit, pressed && styles.pressed]}
                >
                  <Ionicons name="information-circle-outline" size={20} color={managerColors.royalBlue} />
                </Pressable>
              </View>
              <View style={styles.field}>
                <Text style={styles.fieldLabel}>Reason</Text>
                <FilterDropdown
                  label="Resolution reason"
                  options={REASON_OPTIONS}
                  value={reason}
                  onChange={(value) => {
                    setReason(value);
                    setFormError('');
                  }}
                />
              </View>
              <FormField
                label="Note"
                hint={reason === 'other' ? 'Required when reason is Other.' : 'Optional'}
                required={reason === 'other'}
                value={note}
                onChangeText={(value) => {
                  setNote(value);
                  setFormError('');
                }}
                multiline
                numberOfLines={3}
                textAlignVertical="top"
                maxLength={1000}
                accentColor={managerColors.royalBlue}
                labelStyle={styles.fieldLabel}
                hintStyle={styles.fieldHint}
                style={styles.noteInput}
              />
              {formError ? <Text style={styles.error}>{formError}</Text> : null}
            </View>
          ) : null}
        </ScrollView>

        {showResolve ? (
          <View style={styles.footer}>
            <ManagerActionButton
              label="Resolve discrepancy"
              loading={mutation.isPending}
              onPress={requestResolve}
            />
          </View>
        ) : null}
      </ConstrainedWidth>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screenContent: { flex: 1, flexGrow: 1, padding: 0, gap: 0 },
  body: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0 },
  column: { padding: 20, gap: 14, paddingBottom: 24 },
  hero: {
    flexDirection: 'row',
    alignItems: 'stretch',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 8,
  },
  heroItem: { flex: 1, alignItems: 'center', gap: 4, paddingHorizontal: 6 },
  heroDivider: { width: 1, backgroundColor: managerColors.cardBorder },
  heroLabel: {
    color: managerColors.subtext,
    fontFamily: 'Inter_500Medium',
    fontSize: 12,
  },
  // a long quantity wraps ("1,200" / "pcs") instead of being cut off
  heroValue: {
    color: managerColors.ink,
    fontFamily: 'Inter_700Bold',
    fontSize: 18,
    textAlign: 'center',
  },
  diffMissing: { color: '#B91C1C' },
  diffExcess: { color: '#92400E' },
  resolveCard: {
    gap: 12,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    padding: 16,
  },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionTitle: {
    color: managerColors.subtext,
    fontFamily: 'Inter_600SemiBold',
    fontSize: 12,
    letterSpacing: 0.8,
  },
  infoHit: { padding: 2 },
  pressed: { opacity: 0.7 },
  field: { gap: 6 },
  fieldLabel: {
    color: managerColors.ink,
    fontFamily: 'Inter_600SemiBold',
    fontSize: 14,
  },
  fieldHint: {
    color: managerColors.subtext,
    fontFamily: 'Inter_400Regular',
    fontSize: 12,
    lineHeight: 16,
  },
  noteInput: {
    minHeight: 88,
    maxHeight: 140,
    backgroundColor: managerColors.cardSurface,
    borderColor: managerColors.cardBorder,
    borderRadius: 12,
    fontSize: 14,
    fontFamily: 'Inter_400Regular',
  },
  error: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20 },
  footer: {
    gap: 8,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 14,
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
  },
});
