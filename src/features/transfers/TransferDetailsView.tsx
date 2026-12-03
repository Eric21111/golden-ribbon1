import { StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing } from '@/constants/theme';
import { formatDate, formatSnapshottedQuantity, formatTransferDifference, formatTransferReceivedQuantity, isKgMeal } from '@/lib/format';
import type { StockTransferDetails } from '@/types/models';
import { TransferStatusBadge } from './TransferStatusBadge';

function AuditDetail({ label, value }: { label: string; value: string }) {
  return <View style={styles.auditRow}><Text style={styles.label}>{label}</Text><Text style={styles.auditValue}>{value}</Text></View>;
}

export function TransferDetailsView({ transfer }: { transfer: StockTransferDetails }) {
  return (
    <>
      <View style={styles.card}>
        <View style={styles.headerRow}>
          <Text style={styles.number}>{transfer.transfer_number}</Text>
          <TransferStatusBadge status={transfer.status} />
        </View>
        <AuditDetail label="From" value={transfer.from_branch?.name ?? 'Sending branch'} />
        <AuditDetail label="To" value={transfer.to_branch?.name ?? 'Receiving branch'} />
        <AuditDetail label="Created by" value={transfer.created_by_profile?.full_name ?? 'Employee details unavailable'} />
        <AuditDetail label="Sent by" value={transfer.sent_by_profile?.full_name ?? 'Pending'} />
        <AuditDetail label="Sent" value={formatDate(transfer.sent_at)} />
        <AuditDetail label="Received by" value={transfer.received_by_profile?.full_name ?? 'Pending'} />
        <AuditDetail label="Received" value={formatDate(transfer.received_at)} />
        {transfer.notes ? <AuditDetail label="Notes" value={transfer.notes} /> : null}
      </View>
      <Text style={styles.sectionTitle}>Products</Text>
      {transfer.items.map((item) => {
        const kgMeal = isKgMeal(item.inventory_mode);
        const difference = kgMeal || item.quantity_received === null ? null : item.quantity_sent - item.quantity_received;
        const receivedLabel = formatTransferReceivedQuantity(
          transfer.status,
          item.quantity_received,
          item.inventory_mode,
          item.stock_unit_code,
        );
        return (
          <View key={item.id} style={styles.card}>
            <Text style={styles.product}>{item.product?.name ?? `Unavailable product (${item.product_id})`}</Text>
            <AuditDetail label="Sent" value={formatSnapshottedQuantity(item.quantity_sent, item.inventory_mode, item.stock_unit_code)} />
            <AuditDetail label="Received" value={receivedLabel} />
            <AuditDetail
              label="Difference"
              value={formatTransferDifference(
                transfer.status,
                item.quantity_sent,
                item.quantity_received,
                item.inventory_mode,
                item.stock_unit_code,
              )}
            />
            {!kgMeal && difference !== null && difference !== 0 ? (
              <Text style={styles.warning}>{difference > 0 ? `${difference} missing` : `${Math.abs(difference)} excess`}</Text>
            ) : null}
          </View>
        );
      })}
      <Text style={styles.sectionTitle}>Discrepancies</Text>
      {transfer.discrepancies.length === 0 ? <Text style={styles.empty}>No discrepancies found.</Text> : null}
      {transfer.discrepancies.map((item) => {
        const mode = transfer.items.find((line) => line.id === item.stock_transfer_item_id)?.inventory_mode
          ?? item.product?.inventory_mode;
        return (
        <View key={item.id} style={[styles.card, styles.discrepancy]}>
          <Text style={styles.product}>{item.product?.name ?? `Unavailable product (${item.product_id})`}</Text>
          <Text style={styles.warning}>{item.discrepancy_type === 'missing' ? `${item.difference} missing` : `${Math.abs(item.difference)} excess`}</Text>
          <Text style={styles.empty}>
            Expected {formatSnapshottedQuantity(item.quantity_expected, mode, item.stock_unit_code)} · Received{' '}
            {formatSnapshottedQuantity(item.quantity_received, mode, item.stock_unit_code)}
          </Text>
        </View>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  discrepancy: { borderColor: '#FCA5A5' },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.xs },
  number: { color: colors.text, fontSize: 21, fontWeight: '900' },
  auditRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.md },
  label: { color: colors.muted, fontSize: 13 },
  auditValue: { color: colors.text, fontSize: 13, fontWeight: '600', textAlign: 'right', flexShrink: 1 },
  sectionTitle: { color: colors.text, fontSize: 18, fontWeight: '800', marginTop: spacing.sm },
  product: { color: colors.text, fontSize: 16, fontWeight: '800' },
  warning: { color: colors.danger, fontSize: 14, fontWeight: '800' },
  empty: { color: colors.muted, fontSize: 14, lineHeight: 20 },
});
