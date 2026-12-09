import Ionicons from '@react-native-vector-icons/ionicons';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ManagerActionButton } from '@/components/dashboard/ManagerActionButton';
import { managerColors } from '@/components/dashboard/theme';
import { LineList, type ReviewLine } from '@/features/stock/QuantityReviewScreens';

/**
 * The result of a stock write that the server confirmed, as a dialog over the screen it came from: a check mark, one short
 * line, the confirmed lines in a scrolling list (a long purchase never pushes the button off screen) and one fixed Done button.
 * Android back and a tap outside do the same as Done.
 */
export function QuantityDoneModal({
  visible,
  title,
  heading,
  lines,
  quantityCaption,
  notes = null,
  doneLabel = 'Done',
  onDone,
}: {
  visible: boolean;
  title: string;
  heading: string;
  lines: ReviewLine[];
  quantityCaption: string;
  notes?: string | null;
  doneLabel?: string;
  onDone: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const maxHeight = Math.max(320, height - insets.top - insets.bottom - 48);

  return (
    <Modal transparent animationType="fade" visible={visible} onRequestClose={onDone} statusBarTranslucent>
      <View style={[styles.overlay, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }]}>
        <Pressable accessibilityLabel={doneLabel} accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={onDone} />
        <View accessibilityViewIsModal style={[styles.card, { maxHeight }]}>
          <View style={styles.header}>
            <View style={styles.badge}>
              <Ionicons name="checkmark" size={26} color="#15803D" />
            </View>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Text style={styles.heading}>{heading}</Text>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator>
            {lines.length > 0 ? <LineList lines={lines} quantityCaption={quantityCaption} /> : null}
            {notes ? <Text style={styles.notes}>Notes: {notes}</Text> : null}
          </ScrollView>
          <View style={styles.footer}>
            <ManagerActionButton label={doneLabel} onPress={onDone} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(10, 18, 36, 0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    overflow: 'hidden',
  },
  header: { alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 14 },
  badge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#DCFCE7',
  },
  title: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 18, lineHeight: 24, textAlign: 'center' },
  heading: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20, textAlign: 'center' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scrollContent: { paddingHorizontal: 16, paddingBottom: 12, gap: 10 },
  notes: { color: managerColors.subtext, fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 18 },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 18,
    borderTopWidth: 1,
    borderTopColor: managerColors.cardBorder,
    backgroundColor: '#FFFFFF',
  },
});
