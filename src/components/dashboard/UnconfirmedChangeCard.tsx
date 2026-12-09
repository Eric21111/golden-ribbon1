import Ionicons from '@react-native-vector-icons/ionicons';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { managerColors } from './theme';

/**
 * A stock change that was sent but not confirmed (no answer, or the app closed). Same card as the Branch inventory one:
 * white, an amber chip, what it was, why the last check failed, a light-blue Check / Retry, and (optional) a Discard link for
 * when the person has checked that it did not go through.
 */
export function UnconfirmedChangeCard({
  title,
  detail,
  error,
  busy,
  onRetry,
  onDiscard,
  accessibilityLabel,
}: {
  title: string;
  detail: string;
  error?: string | null;
  busy: boolean;
  onRetry: () => void;
  onDiscard?: () => void;
  /** The spoken name of the Check / Retry button, when the screen already has one people know. */
  accessibilityLabel?: string;
}) {
  return (
    <View accessibilityLiveRegion="polite" style={styles.card}>
      <View style={styles.row}>
        <View style={styles.icon}>
          <Ionicons name="sync-outline" size={20} color="#B45309" />
        </View>
        <View style={styles.body}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.detail} numberOfLines={2}>
            {detail}
          </Text>
          {error && !busy ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel ?? `${error ? 'Retry' : 'Check'}: ${title}`}
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={onRetry}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={managerColors.royalBlue} />
          ) : (
            <Text style={styles.buttonLabel}>{error ? 'Retry' : 'Check'}</Text>
          )}
        </Pressable>
      </View>
      {onDiscard && !busy ? (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onDiscard} style={styles.discard}>
          <Text style={styles.discardLabel}>Discard</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: managerColors.cardBorder,
    borderRadius: 16,
    padding: 14,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FEF3C7' },
  body: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: managerColors.ink, fontFamily: 'Inter_600SemiBold', fontSize: 15, lineHeight: 20 },
  detail: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 18 },
  error: { color: '#B91C1C', fontFamily: 'Inter_500Medium', fontSize: 12.5, lineHeight: 17, marginTop: 2 },
  button: {
    minHeight: 38,
    minWidth: 76,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EAF0FB',
  },
  buttonLabel: { color: managerColors.royalBlue, fontFamily: 'Inter_700Bold', fontSize: 14 },
  discard: { alignSelf: 'flex-end', paddingVertical: 4 },
  discardLabel: { color: '#B91C1C', fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  pressed: { opacity: 0.75 },
});
