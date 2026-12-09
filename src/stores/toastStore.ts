import { create } from 'zustand';

/** success: something was saved or done; info: neutral; warning: done, but look at something. Errors use the alert dialog. */
export type ToastTone = 'success' | 'info' | 'warning';

export type Toast = { id: number; message: string; tone: ToastTone };

interface ToastStoreState {
  toast: Toast | null;
  show: (message: string, tone: ToastTone) => void;
  hide: (id: number) => void;
}

let nextId = 1;

/**
 * One short, non-blocking message for routine success ("Branch created"). It replaces the previous one instead of stacking
 * (only the latest result matters) and hides by itself. Confirmations, warnings that need a decision and failures stay in the
 * alert dialog (useAlertStore).
 */
export const useToastStore = create<ToastStoreState>((set) => ({
  toast: null,
  show: (message, tone) => set({ toast: { id: nextId++, message, tone } }),
  hide: (id) => set((state) => (state.toast?.id === id ? { toast: null } : state)),
}));
