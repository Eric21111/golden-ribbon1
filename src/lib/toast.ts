import { useToastStore, type ToastTone } from '@/stores/toastStore';

/** How long a toast stays up. Long enough to read one short sentence. */
export const TOAST_DURATION_MS = 3200;

/** A short, non-blocking confirmation of something that worked, e.g. showToast('Branch created'). */
export function showToast(message: string, tone: ToastTone = 'success') {
  useToastStore.getState().show(message, tone);
}
