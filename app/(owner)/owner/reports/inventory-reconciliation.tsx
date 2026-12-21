import { Redirect } from 'expo-router';

/** Removed from Owner Reports; redirect any stale links back to Reports. */
export default function InventoryReconciliationRoute() {
  return <Redirect href={'/owner/reports' as never} />;
}
