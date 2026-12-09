import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';

import { planButtonRow, type ButtonMetrics } from './buttonLayout';
import { useMeasuredWidth } from './useMeasuredWidth';

/** The props the row reads from each button. ManagerActionButton and AppButton both have them. */
type RowButtonProps = { label: string; icon?: string };

/**
 * Two (or more) buttons side by side, for modal, sheet and screen footers. Labels are never cut and never shrunk: buttons are
 * as wide as their labels need (the rest of the row is shared out), the icons are dropped when that is what it takes to fit,
 * and only when they still do not fit are the buttons stacked full width. The row is measured before it is first drawn
 * (useMeasuredWidth), so it does not flicker from one layout to the other. Every button keeps the same height.
 * Children are ManagerActionButton or AppButton elements (null / false are skipped, e.g. an optional Back button).
 * `estimatedWidth` is only a first guess for platforms that cannot measure before drawing (default: a full-width screen row).
 */
export function ActionButtonRow({
  children,
  gap = 10,
  style,
  estimatedWidth,
}: {
  children: ReactNode;
  gap?: number;
  style?: StyleProp<ViewStyle>;
  estimatedWidth?: number;
}) {
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const { ref, width, onLayout } = useMeasuredWidth(estimatedWidth ?? windowWidth - 40);
  const buttons = Children.toArray(children).filter(isValidElement) as Array<ReactElement<RowButtonProps>>;
  const plan = planButtonRow({
    width,
    gap,
    fontScale,
    buttons: buttons.map((button) => ({
      // a child that is not a button with a label (should not happen) is sized as an empty label rather than crashing
      label: typeof button.props.label === 'string' ? button.props.label : '',
      icon: Boolean(button.props.icon),
      metrics: (button.type as { layoutMetrics?: ButtonMetrics }).layoutMetrics,
    })),
  });
  const stacked = plan.mode === 'stack';

  return (
    <View ref={ref} onLayout={onLayout} style={[stacked ? styles.stack : styles.row, { gap }, style]}>
      {buttons.map((button, index) => (
        <View
          key={button.key ?? index}
          style={stacked ? styles.stackItem : [styles.rowItem, { flexBasis: plan.basis[index] }]}
        >
          {plan.dropIcons ? cloneElement(button, { icon: undefined }) : button}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'stretch', alignSelf: 'stretch' },
  stack: { flexDirection: 'column', alignSelf: 'stretch' },
  rowItem: { flexGrow: 1, flexShrink: 0, minWidth: 0, justifyContent: 'center' },
  stackItem: { alignSelf: 'stretch' },
});
