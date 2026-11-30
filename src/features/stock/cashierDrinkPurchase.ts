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

export type CashierDrinkFieldErrors = {
  name?: string;
  sellingPrice?: string;
  quantity?: string;
};

/** Client checks per field, so each message can sit under its own input. Quantity follows the existing piece-stock rules. */
export function cashierDrinkFieldErrors(input: CashierDrinkPayload): CashierDrinkFieldErrors {
  const { name, sellingPrice, quantity } = cashierDrinkPayload(input);
  const errors: CashierDrinkFieldErrors = {};
  if (name.length < 2 || name.length > 120) errors.name = 'Use 2 to 120 characters.';
  if (!CASHIER_DRINK_PRICE.test(sellingPrice) || Number(sellingPrice) <= 0) {
    errors.sellingPrice = 'Enter a price above 0.';
  }
  if (!isValidPieceOpsQuantity(Number(quantity))) {
    errors.quantity = 'Enter a valid quantity.';
  }
  return errors;
}

/** Client check before review: the first problem, in field order. */
export function cashierDrinkDraftError(input: CashierDrinkPayload): string | null {
  const errors = cashierDrinkFieldErrors(input);
  return errors.name ?? errors.sellingPrice ?? errors.quantity ?? null;
}
