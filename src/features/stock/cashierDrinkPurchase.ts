import { isValidPieceOpsQuantity } from '@/lib/halfStepQuantity';

/** Same price text the cashier drink RPC accepts, and greater than zero. */
export const CASHIER_DRINK_PRICE = /^[0-9]{1,10}(\.[0-9]{1,2})?$/;

export type CashierDrinkPayload = {
  name: string;
  sellingPrice: string;
  quantity: string;
};

export function cashierDrinkPayload(input: CashierDrinkPayload): CashierDrinkPayload {
  return {
    name: input.name.trim(),
    sellingPrice: input.sellingPrice.trim(),
    quantity: input.quantity.trim(),
  };
}

/** Client check before review. Quantity follows the existing piece-stock rules. */
export function cashierDrinkDraftError(input: CashierDrinkPayload): string | null {
  const { name, sellingPrice, quantity } = cashierDrinkPayload(input);
  if (name.length < 2 || name.length > 120) return 'Enter a product name with 2 to 120 characters.';
  if (!CASHIER_DRINK_PRICE.test(sellingPrice) || Number(sellingPrice) <= 0) {
    return 'Enter a selling price greater than zero, with at most two decimals.';
  }
  if (!isValidPieceOpsQuantity(Number(quantity))) {
    return 'Enter a purchased quantity in the allowed steps. Half quantities work only when that stock setting is on.';
  }
  return null;
}
