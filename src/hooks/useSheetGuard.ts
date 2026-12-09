import { useCallback, useRef, useState } from 'react';

import { confirmAction } from '@/lib/confirmAction';
import { DISCARD_DIALOG } from '@/features/products/wizardGuards';

export type SheetGuardState = { dirty: boolean; busy: boolean };

/**
 * Open/close state for a bottom sheet that holds a form. Every way of closing it (Cancel, the X, a tap outside, Android back)
 * goes through `requestClose`: while a save is in flight nothing happens, and typed input is only dropped after "Discard
 * changes?". The form reports what it has through `onGuardChange`; `close` is for after a successful save.
 */
export function useSheetGuard() {
  const [open, setOpen] = useState(false);
  const guard = useRef<SheetGuardState>({ dirty: false, busy: false });

  const close = useCallback(() => {
    guard.current = { dirty: false, busy: false };
    setOpen(false);
  }, []);

  const show = useCallback(() => {
    guard.current = { dirty: false, busy: false };
    setOpen(true);
  }, []);

  const requestClose = useCallback(() => {
    const { dirty, busy } = guard.current;
    if (busy) return;
    if (dirty) {
      confirmAction(DISCARD_DIALOG.title, DISCARD_DIALOG.message, close, {
        cancel: DISCARD_DIALOG.cancel,
        confirm: DISCARD_DIALOG.confirm,
        tone: 'danger',
      });
      return;
    }
    close();
  }, [close]);

  const onGuardChange = useCallback((state: SheetGuardState) => {
    guard.current = state;
  }, []);

  return { open, show, close, requestClose, onGuardChange };
}
