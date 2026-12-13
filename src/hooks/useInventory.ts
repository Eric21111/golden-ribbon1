import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { queryKeys } from '@/lib/queryKeys';
import { initializeMainInventory, listCashierPosInventory, listInventory } from '@/services/inventoryService';
import type { Branch } from '@/types/models';

export function useInventory(branch: Branch | null | undefined, activeOnly = false) {
  return useQuery({
    queryKey: queryKeys.inventory(branch?.id ?? '', activeOnly),
    queryFn: () => listInventory(branch as Branch, activeOnly),
    enabled: Boolean(branch),
  });
}

export function useCashierPosInventory(branchId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.cashierPosInventory(branchId ?? ''),
    queryFn: listCashierPosInventory,
    enabled: Boolean(branchId),
    staleTime: 0,
  });
}

export function useInitializeMainInventory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ items, notes, idempotencyKey }: { items: Array<{ product_id: string; quantity: number | string }>; notes: string | null; idempotencyKey: string }) => initializeMainInventory(items, notes, idempotencyKey),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['inventory'] }),
        client.invalidateQueries({ queryKey: ['inventory-movements'] }),
        client.invalidateQueries({ queryKey: ['products'] }),
      ]);
    },
  });
}
