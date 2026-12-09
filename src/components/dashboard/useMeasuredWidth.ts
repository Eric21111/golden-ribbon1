import { useLayoutEffect, useRef, useState } from 'react';
import type { LayoutChangeEvent, View } from 'react-native';

type Measurable = { getBoundingClientRect?: () => { width: number } };

/**
 * The width a view was laid out at, known BEFORE the first paint so a button row never shows one layout and then jumps to
 * another. On the New Architecture (React Native 0.86) and on web the host element answers getBoundingClientRect() synchronously
 * inside useLayoutEffect, and a state update made there is applied before anything is drawn. `estimate` is only used where that
 * is not available (it is then replaced by the first onLayout); onLayout also follows later changes such as a rotation.
 */
export function useMeasuredWidth(estimate: number) {
  const ref = useRef<View>(null);
  const [width, setWidth] = useState(() => Math.max(0, Math.floor(estimate)));

  useLayoutEffect(() => {
    const rect = (ref.current as unknown as Measurable | null)?.getBoundingClientRect?.();
    if (rect && rect.width > 0) {
      const next = Math.floor(rect.width);
      setWidth((current) => (current === next ? current : next));
    }
  }, []);

  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0) setWidth((current) => (current === next ? current : next));
  };

  return { ref, width, onLayout };
}
