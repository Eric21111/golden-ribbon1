import Ionicons from '@react-native-vector-icons/ionicons';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAuth } from '@/features/auth/AuthProvider';
import { isMainBranchManager } from '@/features/auth/roles';

import { HamburgerButton } from './HamburgerButton';
import { managerColors } from './theme';

interface ManagerScreenHeaderProps {
  title: string;
  subtitle?: string;
  /** Drill-down/detail/create screens get a back button instead of the hamburger. */
  showBack?: boolean;
  /** Optional status badge shown inline with the subtitle — keeps it anchored to the record's identity instead of floating in the body. */
  badge?: ReactNode;
  /** Top-level screens with no drawer to open (e.g. Cashier, which is bottom-tabs only) skip the hamburger entirely. */
  hideMenu?: boolean;
  /** A small action at the right end of the title row (e.g. an icon button). */
  right?: ReactNode;
  /** Replaces the default history back action. Used when this header sits on an in-screen step. */
  onBack?: () => void;
}

export function ManagerScreenHeader({ title, subtitle, showBack = false, badge, hideMenu = false, right, onBack }: ManagerScreenHeaderProps) {
  const { profile } = useAuth();
  // Selling-branch managers have no drawer to open (see app/(manager)/_layout.tsx) — the
  // hamburger would do nothing, so it never renders for them regardless of hideMenu.
  // Owner always has a drawer (see app/(owner)/_layout.tsx) — it's the one place every
  // existing Owner route is reachable, since the bottom tabs are a short list.
  const hasDrawer = (profile?.role === 'manager' && isMainBranchManager(profile)) || profile?.role === 'owner';
  const showHamburger = !hideMenu && hasDrawer;
  // Fallback when there's no back history (e.g. a role's Home tab) — route to that role's own
  // dashboard, not a hardcoded Manager route another role can't even access.
  const roleHome =
    profile?.role === 'owner'
      ? '/owner/dashboard'
      : profile?.role === 'cashier'
        ? '/cashier/dashboard'
        : '/manager/dashboard';
  const goBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(roleHome as never);
    }
  };

  if (showBack) {
    return (
      <View style={styles.header}>
        <View style={[styles.backRow, right ? styles.backRowWithAction : null]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            hitSlop={14}
            onPress={goBack}
            style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
          >
            <Ionicons name="chevron-back" size={24} color={managerColors.ink} />
          </Pressable>
          <View style={styles.backTitleBlock}>
            <Text style={styles.title} numberOfLines={2}>
              {title}
            </Text>
            {subtitle || badge ? (
              <View style={styles.metaRow}>
                {subtitle ? (
                  <Text style={[styles.subtitle, Boolean(badge) && styles.subtitleFlex]} numberOfLines={2}>
                    {subtitle}
                  </Text>
                ) : null}
                {badge}
              </View>
            ) : null}
          </View>
          {right}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.header}>
      {showHamburger ? (
        <View style={styles.topRow}>
          <HamburgerButton />
        </View>
      ) : null}
      <View style={right ? styles.titleRow : undefined}>
        <View style={[styles.titleBlock, right ? styles.titleBlockFlex : null]}>
          <Text style={styles.title} numberOfLines={2}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={styles.subtitle} numberOfLines={2}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {right}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: managerColors.cardBorder,
  },
  topRow: { flexDirection: 'row', alignItems: 'center' },
  backRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  backRowWithAction: { alignItems: 'center' },
  backTitleBlock: { flex: 1, gap: 4, minWidth: 0 },
  backButton: { alignItems: 'center', justifyContent: 'center', paddingTop: 2 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  subtitleFlex: { flex: 1 },
  pressed: { opacity: 0.6 },
  titleBlock: { gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  titleBlockFlex: { flex: 1, minWidth: 0 },
  title: { color: managerColors.ink, fontFamily: 'Inter_700Bold', fontSize: 22 },
  subtitle: { color: managerColors.subtext, fontFamily: 'Inter_400Regular', fontSize: 13 },
});
