import Ionicons, { type IoniconsIconName } from '@react-native-vector-icons/ionicons';
import { useEffect } from 'react';
import { AccessibilityInfo, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { TOAST_DURATION_MS } from '@/lib/toast';
import { useToastStore, type ToastTone } from '@/stores/toastStore';

const TONES: Record<ToastTone, { icon: IoniconsIconName; background: string; border: string; color: string }> = {
  success: { icon: 'checkmark-circle', background: '#ECFDF3', border: '#ABEFC6', color: '#067647' },
  info: { icon: 'information-circle', background: '#EAF0FB', border: '#C9D7F2', color: '#1E3A8A' },
  warning: { icon: 'alert-circle', background: '#FFFAEB', border: '#FEDF89', color: '#B54708' },
};

/**
 * Mounted once at the app root, next to GlobalAlertModal. Shows the latest toast at the top of the screen (clear of footers,
 * tab bars and the keyboard), hides it after TOAST_DURATION_MS, and a tap hides it at once. It never blocks the screen: only the
 * toast itself takes touches. Screen readers hear it once.
 */
export function ToastHost() {
  const toast = useToastStore((state) => state.toast);
  const hide = useToastStore((state) => state.hide);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!toast) return undefined;
    if (Platform.OS !== 'web') AccessibilityInfo.announceForAccessibility(toast.message);
    const timer = setTimeout(() => hide(toast.id), TOAST_DURATION_MS);
    return () => clearTimeout(timer);
  }, [toast, hide]);

  if (!toast) return null;
  const tone = TONES[toast.tone];
  return (
    <View pointerEvents="box-none" style={[styles.layer, { top: insets.top + 8 }]}>
      <Pressable
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        accessibilityLabel={toast.message}
        accessibilityHint="Dismisses the message"
        onPress={() => hide(toast.id)}
        style={[styles.toast, { backgroundColor: tone.background, borderColor: tone.border }]}
      >
        <Ionicons name={tone.icon} size={20} color={tone.color} />
        <Text style={[styles.message, { color: tone.color }]}>{toast.message}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', left: 16, right: 16, alignItems: 'center', zIndex: 1000, elevation: 1000 },
  toast: {
    maxWidth: 480,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    shadowColor: '#0A1224',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 14,
  },
  message: { flex: 1, minWidth: 0, fontFamily: 'Inter_600SemiBold', fontSize: 14, lineHeight: 20 },
});
