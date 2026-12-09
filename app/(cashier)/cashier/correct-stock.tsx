import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Redirect } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Screen } from '@/components/Screen';
import { UnconfirmedChangeCard } from '@/components/dashboard/UnconfirmedChangeCard';
import { ManagerScreenHeader } from '@/components/dashboard/ManagerScreenHeader';
import { managerColors } from '@/components/dashboard/theme';
import { useAuth } from '@/features/auth/AuthProvider';
import { readPendingCorrection, savePendingCorrection } from '@/features/pos/stockCorrection';
import { correctStock } from '@/services/stockCorrectionService';
import { alertNotice } from '@/lib/confirmAction';
import { getErrorMessage, isUncertainWriteError } from '@/lib/errors';
import { showToast } from '@/lib/toast';

// A previous APK may have sent a correction and lost the response. The check re-sends the saved request (same key), so it can
// never be applied twice; once it is answered the saved request is cleared and the screen goes back to Branch inventory.
export default function LegacyCorrectionReceipt() {
  const userId = useAuth().profile?.id ?? '';
  const client = useQueryClient();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  let pending;
  try { pending = readPendingCorrection(userId); }
  catch {
    return (
      <Screen backgroundColor="#FFFFFF" edges={['top']}>
        <ManagerScreenHeader title="Last stock correction" showBack />
        <View style={styles.card}>
          <Text style={styles.body}>Unable to read your last stock correction. Ask your manager to check the stock history.</Text>
        </View>
      </Screen>
    );
  }
  if (!pending) return <Redirect href={'/cashier/inventory' as never} />;
  const request = pending;
  async function checkReceipt() {
    if (sending.current) return;
    sending.current = true; setBusy(true); setError('');
    try {
      await correctStock(request);
      savePendingCorrection(userId, null);
      showToast('Stock correction confirmed');
      await client.invalidateQueries({queryKey:['inventory']});
    } catch (e) {
      // a database or PostgREST code is a definite answer: nothing was applied, so the saved request is dropped and the screen
      // goes back to Branch inventory. Anything else may have been applied: it stays, and only the same request is re-sent.
      if (isUncertainWriteError(e)) {
        setError("Couldn't confirm the correction. Check your connection and tap Retry. It is never applied twice.");
      } else {
        savePendingCorrection(userId, null);
        alertNotice('Stock correction not saved', getErrorMessage(e), 'danger');
      }
    } finally { sending.current = false; setBusy(false); }
  }
  return (
    <Screen backgroundColor="#FFFFFF" edges={['top']}>
      <ManagerScreenHeader title="Last stock correction" showBack />
      <View style={styles.pending}>
        <UnconfirmedChangeCard
          title="Unconfirmed stock correction"
          detail="From your previous app session. Check it before correcting stock again."
          error={error || null}
          busy={busy}
          onRetry={() => void checkReceipt()}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    margin: 20,
    padding: 16,
    gap: 10,
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
  },
  body: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  pending: { margin: 20 },
});
