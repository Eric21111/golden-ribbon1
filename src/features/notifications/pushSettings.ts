import type { UserRole } from '@/types/models';

import type { PushPermission } from './pushNotifications';

export type PushSettingAction = 'enable' | 'settings' | null;

export function pushPermissionExplanation(role: UserRole): string {
  return role === 'cashier'
    ? 'Get alerts when the Main Branch sends stock to your branch.'
    : 'Get alerts when a branch submits a stock return.';
}

/** What the Notifications row shows. Never re-prompts after the OS stops allowing it. */
export function pushSettingState(permission: PushPermission | null): {
  label: string;
  detail: string;
  action: PushSettingAction;
} {
  if (!permission) return { label: 'Notifications', detail: 'Checking…', action: null };
  switch (permission.status) {
    case 'granted':
      return { label: 'Notifications on', detail: 'This device receives alerts.', action: null };
    case 'undetermined':
      return { label: 'Enable Notifications', detail: 'Get alerts on this device.', action: 'enable' };
    case 'denied':
      return permission.canAskAgain
        ? { label: 'Enable Notifications', detail: 'Notifications are off for this device.', action: 'enable' }
        : {
            label: 'Notifications off',
            detail: 'Turn them on in your phone settings. Badges in the app still update.',
            action: 'settings',
          };
    default:
      return { label: 'Notifications', detail: 'Not available on this device.', action: null };
  }
}
