import Ionicons, { type IoniconsIconName } from '@react-native-vector-icons/ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { BUTTON_MAX_FONT_SCALE, fitButtonLabel } from './buttonLayout';
import { managerGradients } from './theme';
import { useMeasuredWidth } from './useMeasuredWidth';

export interface ManagerActionButtonProps {
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'danger' | 'destructive';
  icon?: IoniconsIconName;
  /** Extra style for the button itself, e.g. horizontal padding on a button that is not full width. */
  style?: StyleProp<ViewStyle>;
}

const VARIANTS = {
  // light blue
  secondary: { box: 'secondary', label: 'secondaryLabel', tint: managerGradients.hero[1] },
  // solid red: the confirm button of something that cannot be undone
  destructive: { box: 'destructive', label: 'destructiveLabel', tint: '#FFFFFF' },
  // light red
  danger: { box: 'danger', label: 'dangerLabel', tint: '#B91C1C' },
  // navy gradient
  primary: { box: 'primary', label: 'primaryLabel', tint: '#FFFFFF' },
} as const;

/**
 * The app's action button. Its label is never cut ("…") and never shrunk: the button measures its own width before it is first
 * drawn and shows the label on one line, dropping the icon if that is what it takes. Only a label wider than the whole button
 * even without its icon (a long branch name at the largest system font) wraps onto a second line, and the button grows taller.
 * Rows of buttons (ActionButtonRow) make room first, so in a row the label is always on one line.
 * While loading, the label is replaced by a spinner; the button keeps its size and is still read out by its label.
 */
export function ManagerActionButton({
  label,
  onPress,
  loading = false,
  disabled = false,
  variant = 'primary',
  icon,
  style,
}: ManagerActionButtonProps) {
  const isDisabled = disabled || loading;
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const { ref, width, onLayout } = useMeasuredWidth(windowWidth - 40);
  const fit = fitButtonLabel(label, width, { icon: Boolean(icon), fontScale });
  const look = VARIANTS[variant];

  const content = loading ? (
    <ActivityIndicator color={look.tint} />
  ) : (
    <View style={styles.content}>
      {icon && fit.showIcon ? <Ionicons name={icon} size={18} color={look.tint} /> : null}
      <Text
        style={styles[look.label] as StyleProp<TextStyle>}
        numberOfLines={fit.singleLine ? 1 : undefined}
        maxFontSizeMultiplier={BUTTON_MAX_FONT_SCALE}
      >
        {label}
      </Text>
    </View>
  );

  return (
    <Pressable
      ref={ref}
      onLayout={onLayout}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      aria-busy={loading}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) =>
        variant === 'primary'
          ? [pressed && styles.pressed, isDisabled && styles.disabled]
          : [styles[look.box], style, pressed && styles.pressed, isDisabled && styles.disabled]
      }
    >
      {variant === 'primary' ? (
        <LinearGradient
          colors={managerGradients.hero}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={[styles.primary, style]}
        >
          {content}
        </LinearGradient>
      ) : (
        content
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The buttons are at least 54 tall, never exactly 54: a label that wraps (a long label, a larger system font) makes the
  // button taller instead of being clipped.
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexShrink: 1 },
  primary: {
    minHeight: 54,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryLabel: { flexShrink: 1, textAlign: 'center', color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 15 },
  secondary: {
    minHeight: 54,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EAF0FB',
  },
  secondaryLabel: { flexShrink: 1, textAlign: 'center', color: managerGradients.hero[1], fontFamily: 'Inter_700Bold', fontSize: 15 },
  danger: {
    minHeight: 54,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FEE2E2',
  },
  dangerLabel: { flexShrink: 1, textAlign: 'center', color: '#B91C1C', fontFamily: 'Inter_700Bold', fontSize: 15 },
  destructive: {
    minHeight: 54,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#DC2626',
  },
  destructiveLabel: { flexShrink: 1, textAlign: 'center', color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 15 },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.5 },
});
