import { create } from 'zustand';

/**
 * What the dialog's icon says. danger: the action failed ("… not saved", "Can't …" after trying) or cannot be undone.
 * warning: blocked before trying (a check failed, input missing), done only in part, or the result is not known yet (never a
 * failure). info: neutral. success: done (routine successes use a toast instead, see lib/toast.ts).
 */
export type AlertTone = 'warning' | 'danger' | 'info' | 'success';

type ConfirmRequest = {
  kind: 'confirm';
  tone: AlertTone;
  title: string;
  message: string;
  cancelLabel: string;
  confirmLabel: string;
  onConfirm: () => void;
  /** A second action that takes the place of Cancel (the dialog closes first, then it runs). Tapping outside still closes. */
  secondary?: { label: string; onPress: () => void };
  /** Shows a light-gray X in the corner. Tapping outside the dialog closes it either way. */
  closeButton?: boolean;
};

type NoticeRequest = {
  kind: 'notice';
  tone: AlertTone;
  title: string;
  message: string;
};

type AlertRequest = ConfirmRequest | NoticeRequest;

interface AlertStoreState {
  request: AlertRequest | null;
  /** Dialogs waiting for the one on screen to be answered, in order. */
  queue: AlertRequest[];
  show: (request: AlertRequest) => void;
  dismiss: () => void;
}

const sameRequest = (a: AlertRequest, b: AlertRequest) =>
  a.kind === b.kind && a.title === b.title && a.message === b.message;

/** Backs the app-wide confirm/alert dialog (see GlobalAlertModal + confirmAction.ts) — replaces
 * window.confirm/window.alert (ugly on web) and Alert.alert (inconsistent look vs. the rest of
 * the app on native) with one styled modal on every platform.
 * One dialog at a time: a dialog raised while another is showing waits its turn, so an unanswered confirmation is never
 * replaced (a late success notice used to wipe out an open "Finalize End Shift?"). The same dialog twice in a row is shown once. */
export const useAlertStore = create<AlertStoreState>((set) => ({
  request: null,
  queue: [],
  show: (request) =>
    set((state) => {
      if (!state.request) return { request };
      const last = state.queue[state.queue.length - 1] ?? state.request;
      if (sameRequest(last, request)) return state;
      return { queue: [...state.queue, request] };
    }),
  dismiss: () => set((state) => ({ request: state.queue[0] ?? null, queue: state.queue.slice(1) })),
}));
