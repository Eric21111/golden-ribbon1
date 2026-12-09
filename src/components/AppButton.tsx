import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  type PressableProps,
  type StyleProp,
  type TextStyle,
} from 'react-native';

import { BUTTON_MAX_FONT_SCALE, fitButtonLabel, type ButtonMetrics } from '@/components/dashboard/buttonLayout';
import { useMeasuredWidth } from '@/components/dashboard/useMeasuredWidth';
import { colors, radius, spacing } from '@/constants/theme';

interface AppButtonProps extends Omit<PressableProps, 'children'> {
  label: string;
  loading?: boolean;
  variant?: 'primary' | 'secondary' | 'danger';
  labelStyle?: StyleProp<TextStyle>;
}

/** 16px system bold label (at most 1.08x as wide as Inter Bold), 16 padding and a 1px border on each side. */
const APP_BUTTON_METRICS: ButtonMetrics = { fontSize: 16, fontFactor: 1.08, padding: spacing.md * 2 + 2 };

/**
 * The plain button. Like ManagerActionButton, its label is never cut ("…") and never shrunk: it measures its width before it is
 * first drawn and keeps the label on one line when it fits; only a label wider than the whole button wraps.
 */
export function AppButton({
  label,
  loading = false,
  variant = 'primary',
  disabled,
  style,
  labelStyle,
  ...props
}: AppButtonProps) {
  const isDisabled = disabled || loading;
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const { ref, width, onLayout } = useMeasuredWidth(windowWidth - 40);
  const fit = fitButtonLabel(label, width, { fontScale, metrics: APP_BUTTON_METRICS });
  return (
    <Pressable
      ref={ref}
      onLayout={onLayout}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(isDisabled), busy: loading }}
      aria-busy={loading}
      disabled={isDisabled}
      style={(state) => [
        styles.base,
        styles[variant],
        state.pressed && !isDisabled && styles.pressed,
        isDisabled && styles.disabled,
        typeof style === 'function' ? style(state) : style,
      ]}
      {...props}
    >
      {loading ? (
        <ActivityIndicator color={variant === 'secondary' ? colors.primary : colors.surface} />
      ) : (
        <Text
          style={[styles.label, variant === 'secondary' && styles.secondaryLabel, labelStyle]}
          numberOfLines={fit.singleLine ? 1 : undefined}
          maxFontSizeMultiplier={BUTTON_MAX_FONT_SCALE}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/** Read by ActionButtonRow to size an AppButton in a row. */
AppButton.layoutMetrics = APP_BUTTON_METRICS;

const styles = StyleSheet.create({
  base: {
    minHeight: 48,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderWidth: 1,
  },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  secondary: { backgroundColor: colors.surface, borderColor: colors.primary },
  danger: { backgroundColor: colors.danger, borderColor: colors.danger },
  pressed: { opacity: 0.82 },
  disabled: { opacity: 0.55 },
  label: { color: colors.surface, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  secondaryLabel: { color: colors.primary },
});
