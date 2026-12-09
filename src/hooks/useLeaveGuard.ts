import { useNavigation } from 'expo-router';
import { useEffect, useRef } from 'react';

import { confirmAction } from '@/lib/confirmAction';
import { DISCARD_DIALOG } from '@/features/products/wizardGuards';

type GuardState = {
  /** A review step is showing: leaving goes back to the edit step instead (header ‹ is wired the same way). */
  review?: { active: boolean; back: () => void };
  /** Something was typed that would be lost. */
  dirty: boolean;
  /** A save is in flight: stay until it finishes (its result decides where to go). */
  busy?: boolean;
  /** A save whose result is not known: leaving needs its own warning (the change may already be saved). */
  unconfirmed?: { title: string; message: string } | null;
};

/**
 * Protects a screen's unsaved input from every way of leaving it: the header back button (router.back), the Android back
 * button, and any navigation that removes the screen. Uses the screen's `beforeRemove` event through expo-router's
 * useNavigation() (usePreventRemove is only in SDK 58+, and SDK 56+ apps must not import @react-navigation directly).
 * Call `allowLeave()` right before navigating away after a successful save, so that navigation is not questioned.
 */
export function useLeaveGuard(state: GuardState) {
  const navigation = useNavigation();
  const latest = useRef(state);
  latest.current = state;
  const leaving = useRef(false);

  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (leaving.current) return;
        const { review, dirty, busy, unconfirmed } = latest.current;
        if (busy) {
          event.preventDefault();
          return;
        }
        if (review?.active) {
          event.preventDefault();
          review.back();
          return;
        }
        const leave = () => {
          leaving.current = true;
          navigation.dispatch(event.data.action);
        };
        if (unconfirmed) {
          event.preventDefault();
          confirmAction(unconfirmed.title, unconfirmed.message, leave, { cancel: 'Stay', confirm: 'Leave', tone: 'warning' });
          return;
        }
        if (dirty) {
          event.preventDefault();
          confirmAction(DISCARD_DIALOG.title, DISCARD_DIALOG.message, leave, {
            cancel: DISCARD_DIALOG.cancel,
            confirm: DISCARD_DIALOG.confirm,
            tone: 'danger',
          });
        }
      }),
    [navigation],
  );

  return {
    /** The next navigation away is intended (a save finished): do not ask. */
    allowLeave: () => {
      leaving.current = true;
    },
  };
}
