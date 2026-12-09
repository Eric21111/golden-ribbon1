function logDevError(error: unknown): void {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.error('[product-error]', readErrorMessage(error));
  }
}

function readErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error) {
    const parts: string[] = [];
    if ('message' in error && error.message) parts.push(String(error.message));
    if ('details' in error && error.details) parts.push(String(error.details));
    if ('hint' in error && error.hint) parts.push(String(error.hint));
    if ('code' in error && error.code) parts.push(`code=${String(error.code)}`);
    if (parts.length) return parts.join(' | ');
  }
  if (error instanceof Error) return error.message;
  return '';
}

function isNetworkError(message: string): boolean {
  return message.includes('fetch') || message.includes('network') || message.includes('failed to send');
}

/** Maps backend failures to an allow-list of user-safe messages. Never return raw backend text here. */
export function getErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();
  if (message.includes('stock changed while you were counting')) return 'Stock changed while you were counting. Refresh and count the remaining stock again.';
  if (message.includes('count is unchanged')) return 'The count is unchanged; no correction is needed.';
  if (message.includes('valid whole stock count')) return 'Enter a whole stock count from 0 to 999999 and select a reason.';
  if (message.includes('different correction')) return 'This confirmation belongs to another correction. Review correction history before trying again.';
  if (message.includes('active shift is required')) return 'An active shift is required. Complete pending remittance first.';
  if (message.includes('branch inventory is frozen')) return 'Stock corrections are locked during pending remittance and after final close for the day.';
  if (message.includes('active cashier required')) return 'Sign in with an active cashier account to correct stock.';
  if (message.includes('does not belong to your branch inventory')) return 'Select a stock item from your assigned branch.';
  if (message.includes('branches_one_main_branch')) return 'Only one branch can be marked as the Main Branch.';
  if (message.includes('branches_code_unique_ci')) return 'That branch code is already in use.';
  if (
    message.includes('products_sku_unique_ci')
    || (message.includes('sku') && (message.includes('already') || message.includes('duplicate') || message.includes('23505')))
  ) {
    return 'That SKU is already in use. Check Products and Archived Products.';
  }
  if (message.includes('products_name_unique_ci')) return 'A product with that name already exists.';
  if (message.includes('shift remittance not found') || message.includes('shift id is required')) {
    return 'This shift remittance could not be opened. Go back to the remittance list and try that shift again.';
  }
  if (message.includes('each variant name may appear only once') || message.includes('duplicate_variant_name')) {
    return 'Each variant name may appear only once.';
  }
  if (message.includes('provide 1 to 50 variants')) return 'Add between 1 and 50 variants.';
  if (message.includes('each variant requires a name')) {
    return 'Each variant needs a name and a price with at most two decimals.';
  }
  if (message.includes('catalog item requires a product')) {
    return 'Each selling branch needs a valid price with at most two decimals.';
  }
  if (message.includes('configure the branch catalog price')) {
    return 'Save the selling-branch price before adding variant prices.';
  }
  if (message.includes('catalog branch is missing')) return 'That selling branch is missing or inactive.';
  if (message.includes('product does not exist')) return 'That product could not be found. Try creating it again.';
  if (message.includes('become active only') || message.includes('opening stock is set')) {
    return 'This product can be enabled only after Main Branch sets opening stock.';
  }
  if (message.includes('unauthorized') || message.includes('permission denied') || message.includes('owner access')) return 'You are not authorized to perform this action.';
  if (message.includes('inactive account') || message.includes('profile is inactive')) return 'This account is inactive. Contact the owner.';
  if (
    message.includes('schema cache')
    || message.includes('could not find the function')
    || message.includes('pgrst202')
    || message.includes('pgrst203')
  ) {
    return 'The requested service is currently unavailable.';
  }
  if (message.includes('incomplete_branch_pricing')) {
    return 'Complete the pricing for all selected branches.';
  }
  if (message.includes('invalid_product_price')) return 'Price must be a valid non-negative amount.';
  if (message.includes('invalid_branch')) return 'That selling branch is missing or inactive.';
  if (isSessionExpired(message)) return SESSION_EXPIRED_MESSAGE;
  if (isNetworkError(message)) return 'Unable to connect. Check your internet connection and try again.';
  return 'Something went wrong. Please try again.';
}

/** Same words on every screen (the inventory message used to mention transfers on waste, returns and discrepancies too). */
export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Sign in again to continue.';

function isSessionExpired(message: string): boolean {
  return message.includes('jwt expired') || message.includes('invalid jwt') || message.includes('not authenticated') || message.includes('sign in required');
}

/**
 * A write whose result is NOT known: the request may or may not have been applied (no connection, a timeout, the app stopped
 * waiting). A definite answer from the server always carries an error code (P0001, 22023, 40001, 42501, …); a failed or
 * unanswered request does not. Retry such a write with the SAME idempotency key and payload, never a new one.
 */
export function isUncertainWriteError(error: unknown): boolean {
  const code = typeof error === 'object' && error && 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
  // A database (SQLSTATE: five characters) or PostgREST (PGRST…) code is a definite answer, whatever the words say: e.g. 57014
  // "canceling statement due to statement timeout" was rolled back, so nothing was applied. A transport code such as
  // ECONNRESET or ABORT_ERR is not an answer. Only the code decides, never a word in the message.
  return !(/^[0-9A-Z]{5}$/.test(code) || /^PGRST\d+$/.test(code));
}

function stockUseValidationMessage(error: unknown): string | null {
  if (
    typeof error === 'object'
    && error
    && 'name' in error
    && error.name === 'StockUseValidationError'
    && 'message' in error
    && error.message
  ) {
    return String(error.message);
  }
  const message = readErrorMessage(error).toLowerCase();
  if (message.includes('duplicate_stock_use') || message.includes('each ingredient may appear only once')) {
    return 'Each stock item may appear only once per product or variant.';
  }
  if (message.includes('invalid_stock_use') && message.includes('quantity')) {
    return 'Enter a valid stock item quantity.';
  }
  if (message.includes('portion-unit ingredients require whole')) {
    return 'Portion-unit stock items require whole stock-unit quantities.';
  }
  return null;
}

/**
 * Archive, restore, and delete explain why they stopped. Other failures stay on the shared safe list.
 */
export function getRetentionActionMessage(error: unknown): string {
  const line = (readErrorMessage(error).split('|')[0] ?? '').trim();
  const lower = line.toLowerCase();
  // Shorter wording for the long database reasons. The names and counts inside them are kept.
  const recipe = /^cannot archive this product while other products still use it in a recipe: (.+?)\.?$/i.exec(line);
  if (recipe) return `Cannot archive. It is used in a recipe by ${recipe[1]}.`;
  const held = /^cannot archive this product while a held return remains at (.+?)\.?$/i.exec(line);
  if (held) return `Cannot archive while a held return remains at ${held[1]}.`;
  if (/^cannot archive this product while a transfer, return, held return, or discrepancy is still open/i.test(line)) {
    return 'Cannot archive while a transfer, return, or discrepancy is open.';
  }
  const restore = /^cannot restore this product until archived items it uses are restored: (.+?)\.?$/i.exec(line);
  if (restore) return `Cannot restore until these are restored first: ${restore[1]}.`;
  const kept = /^cannot delete this (product|branch) because records must be kept \((.+?)\)\./i.exec(line);
  if (kept) {
    return `Cannot delete. Records must be kept (${kept[2]}). ${kept[1] === 'product' ? 'Restore it instead.' : 'Deactivate the branch instead.'}`;
  }
  if (
    lower.startsWith('cannot archive')
    || lower.startsWith('cannot restore')
    || lower.startsWith('cannot delete')
    || lower.startsWith('only archived')
    || lower.startsWith('the main branch')
    || lower.startsWith('archived products cannot')
    || lower.startsWith('this product was already')
    || lower.startsWith('this branch was already')
    || lower.startsWith('archive status can only')
  ) {
    return line;
  }
  return getErrorMessage(error);
}

/** Create/Edit product screens only — product-specific PGRST202 wording. */
export function getProductErrorMessage(error: unknown): string {
  logDevError(error);
  const stockUseMessage = stockUseValidationMessage(error);
  if (stockUseMessage) return stockUseMessage;
  const message = readErrorMessage(error).toLowerCase();
  if (
    message.includes('create_inventory_product')
    || message.includes('update_inventory_product')
    || message.includes('set_product_sell_in_pos')
  ) {
    return 'Stock-only save failed. The Show in Cashier POS database update has not been applied yet.';
  }
  if (
    message.includes('schema cache')
    || message.includes('could not find the function')
    || message.includes('pgrst202')
    || message.includes('pgrst203')
  ) {
    return 'Product service is unavailable. Please contact the Owner.';
  }
  if (message.includes('incomplete_branch_pricing') && message.includes('every enabled variant')) {
    return 'Enter a price for every enabled variant.';
  }
  if (message.includes('clear every current balance')) {
    return 'Clear every current balance, including Main Branch, before changing inventory type.';
  }
  if (message.includes('open transfers')) {
    return 'Finish or cancel open transfers for this product before changing inventory type.';
  }
  if (message.includes('open returns')) {
    return 'Finish or cancel open returns for this product before changing inventory type.';
  }
  if (message.includes('inventory type')) return 'Inventory type must be piece stock or a KG-delivered meal.';
  return getErrorMessage(error);
}

export function getAuthErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();

  if (message.includes('invalid login credentials')) {
    return 'The email or PIN is incorrect.';
  }
  if (message.includes('email not confirmed')) {
    return 'This account has not been confirmed yet.';
  }
  if (message.includes('inactive account') || message.includes('profile is inactive') || message.includes('user is banned')) {
    return 'This account is inactive. Contact the owner.';
  }
  if (message.includes('rate limit') || message.includes('too many requests')) {
    return 'Too many sign-in attempts. Wait a minute, then try again.';
  }
  if (isNetworkError(message)) {
    return 'Unable to connect. Check your internet connection and try again.';
  }
  return 'Unable to sign in. Please try again.';
}

export function getChangePasswordErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();

  if (
    message.includes('invalid login credentials') ||
    message.includes('invalid_credentials') ||
    message.includes('invalid credentials')
  ) {
    return 'Current PIN is incorrect.';
  }
  if (
    message.includes('session has expired') ||
    message.includes('auth session missing') ||
    message.includes('jwt expired') ||
    message.includes('not authenticated')
  ) {
    return 'Your session has expired. Sign in again.';
  }
  if (
    message.includes('different from the old') ||
    message.includes('same as the old') ||
    message.includes('should be different')
  ) {
    return 'New PIN must be different from the current PIN.';
  }
  if (
    message.includes('leaked') ||
    message.includes('pwned') ||
    message.includes('weak') ||
    message.includes('at least') ||
    message.includes('too short') ||
    message.includes('characters')
  ) {
    return 'The new PIN was rejected by the account security settings.';
  }
  if (isNetworkError(message)) {
    return 'Unable to connect. Check your internet connection and try again.';
  }
  return 'The PIN could not be changed. Please try again.';
}

export function getChangeEmailErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();

  if (
    message.includes('invalid login credentials') ||
    message.includes('invalid_credentials') ||
    message.includes('invalid credentials')
  ) {
    return 'Current PIN is incorrect.';
  }
  if (
    message.includes('session has expired') ||
    message.includes('auth session missing') ||
    message.includes('jwt expired') ||
    message.includes('not authenticated')
  ) {
    return 'Your session has expired. Sign in again.';
  }
  if (
    message.includes('unauthorized') ||
    message.includes('main branch manager') ||
    message.includes('limited to the owner')
  ) {
    return 'You are not authorized to change this email.';
  }
  if (
    message.includes('already registered') ||
    message.includes('already been registered') ||
    message.includes('already exists')
  ) {
    return 'That email is already registered.';
  }
  if (
    message.includes('different from the current') ||
    message.includes('same as the current') ||
    message.includes('must be different')
  ) {
    return 'New email must be different from the current email.';
  }
  if (message.includes('do not match')) {
    return 'Emails do not match.';
  }
  if (
    message.includes('invalid email') ||
    message.includes('email address is invalid') ||
    message.includes('unable to validate email') ||
    message.includes('valid email')
  ) {
    return 'Enter a valid email address.';
  }
  if (message.includes('rate limit') || message.includes('too many')) {
    return 'Too many email-change attempts. Please try again later.';
  }
  if (isNetworkError(message)) {
    return 'Unable to connect. Check your internet connection and try again.';
  }
  return 'The email could not be changed. Please try again.';
}

export function getChangeNameErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();

  if (
    message.includes('session has expired') ||
    message.includes('auth session missing') ||
    message.includes('jwt expired') ||
    message.includes('not authenticated') ||
    message.includes('authentication is required')
  ) {
    return 'Your session has expired. Sign in again.';
  }
  if (message.includes('between 2 and 120') || message.includes('full name')) {
    return 'Enter a name with 2 to 120 characters.';
  }
  if (message.includes('account profile was not found')) {
    return 'Your account profile was not found.';
  }
  if (isNetworkError(message)) {
    return 'Unable to connect. Check your internet connection and try again.';
  }
  return 'Your name could not be updated. Please try again.';
}

export function getInventoryErrorMessage(error: unknown): string {
  logDevError(error);
  const message = readErrorMessage(error).toLowerCase();

  if (message.includes('frozen') || message.includes('pending inventory reconciliation')) {
    return 'Branch stock is locked until remittance is complete.';
  }
  if (message.includes('non-returnable')) return 'This product must stay at the branch and cannot be returned.';
  // An archived product vanishes from POS and stock lists. Check this before the generic 42501 branch.
  if (message.includes('archived products cannot') || message.includes('restore this product before')) {
    return 'This product is archived and cannot be used for this action.';
  }

  if (message.includes('already been resolved')) {
    return 'This discrepancy has already been resolved.';
  }
  if (message.includes('not allowed to resolve') || message.includes('only the main branch manager can resolve')) {
    return 'You are not allowed to resolve discrepancies.';
  }
  if (message.includes('discrepancy is no longer available')) {
    return 'This discrepancy is no longer available.';
  }
  if (message.includes('select a resolution reason')) {
    return 'Select a resolution reason.';
  }
  if (message.includes('enter a note for this resolution')) {
    return 'Enter a note for this resolution.';
  }

  if (message.includes('returns from selling branches are created by cashiers')) {
    return 'Cashiers create stock returns. Managers cannot create returns.';
  }
  if (
    message.includes('main branch manager') &&
    (message.includes('receive') || message.includes('required'))
  ) {
    return 'Only the Main Branch Manager can receive returns.';
  }
  if (message.includes('selling branch manager cannot receive')) {
    return 'Only the Main Branch Manager can receive returns.';
  }
  if (message.includes('return') && message.includes('already been received')) {
    return 'This return has already been received.';
  }
  if (
    message.includes('no longer available for receiving') ||
    message.includes('unable to load return')
  ) {
    return 'This return is no longer available for receiving.';
  }
  if (message.includes('received quantity cannot be negative')) {
    return 'Received quantity cannot be negative.';
  }
  if (
    message.includes('enter a valid received quantity') ||
    message.includes('received quantities must be')
  ) {
    return 'Enter a valid received quantity.';
  }

  if (message.includes('at least one item') || message.includes('requires an actual received')) {
    return 'This transfer could not be finalized. Pull to refresh and try again.';
  }
  if (message.includes('choose a drink')) return 'Choose a drink for this meal option before checkout.';
  if (message.includes('does not include a drink')) return 'Remove the drink from an option that does not include one.';
  if (message.includes('select a meal option') || message.includes('variant) for')) {
    return 'Select a meal option before checkout.';
  }
  // A product with options and none enabled at this branch (confirm_sale: 'No option of "X" is available at this branch.').
  if (message.includes('no option of')) {
    return 'An item in this order has no available option at this branch. Remove it from the order.';
  }
  if (message.includes('insufficient payment')) return 'The payment amount does not cover the order total. Review the total and try again.';
  if (message.includes('insufficient stock')) return 'There is not enough stock to complete this operation.';
  if (message.includes('main-tracked only') || message.includes('no automatic kg')) {
    return 'KG inventory is tracked at the Main Branch only. This action is not available for KG products.';
  }
  if (message.includes('not marked non-returnable')) {
    return 'Turn on Keep Unsold Stock at Branch in product settings before recording a local purchase.';
  }
  if (message.includes('kg discrepancy note is required')) {
    return 'Enter a discrepancy note for this KG product.';
  }
  if (message.includes('inventory type changed while this shipment was in transit')) {
    return 'Product inventory type changed while this transfer was in transit.';
  }
  if (message.includes('already been received') || message.includes('not pending receipt')) {
    return 'This transfer has already been received.';
  }
  if (message.includes('duplicate key') || message.includes('transfer_once') || message.includes('code=23505')) {
    return 'This transfer has already been received.';
  }
  if (message.includes('another branch')) return 'You cannot receive a transfer assigned to another branch.';
  if (message.includes('destination branch')) return 'The destination branch is inactive or invalid.';
  if (message.includes('product is missing or inactive')) return 'A selected product is disabled or unavailable.';
  if (message.includes('opening stock has already')) {
    return 'This product already has stock without an opening record. Ask the Owner to review it.';
  }
  if (message.includes('opening quantities must be')) {
    return 'Enter a whole quantity between 1 and 999999.';
  }
  if (message.includes('describe what is wrong')) {
    return 'Describe the discrepancy before confirming.';
  }
  if (message.includes('different quantity than sent')) {
    return 'Enter a quantity different from the amount sent, or confirm it arrived as sent.';
  }
  if (message.includes('cashier confirmation') || message.includes('cashier shipment confirmation')) {
    return 'This branch uses cashier confirmation. Open Incoming and tap Arrived.';
  }
  if (message.includes('counted manager receive')) {
    return 'This branch uses cashier confirmation. Open Incoming and tap Arrived.';
  }
  if (message.includes('invalid request key')) return 'The request expired. Tap Arrived again.';
  if (message.includes('unable to load transfer')) return 'That transfer could not be loaded. Pull to refresh and try again.';
  if (
    message.includes('invalid input syntax') ||
    message.includes('uuid') ||
    message.includes('22p02')
  ) {
    return 'That transfer could not be loaded. Pull to refresh and try again.';
  }
  if (
    message.includes('jwt') ||
    message.includes('session') ||
    message.includes('not authenticated') ||
    message.includes('sign in required')
  ) {
    return SESSION_EXPIRED_MESSAGE;
  }
  if (
    message.includes('schema cache') ||
    message.includes('could not find the function') ||
    message.includes('pgrst202') ||
    message.includes('pgrst203')
  ) {
    return 'The app is out of date with the server. Update the app or try again shortly.';
  }
  if (message.includes('no leftover stock')) return 'There is no leftover stock to return.';
  if (message.includes('too many leftover')) return 'There are too many leftover products to return at once.';
  if (message.includes('positive') || message.includes('zero or greater')) return 'Enter a valid quantity.';
  if (message.includes('unauthorized') || message.includes('permission') || message.includes('42501')) {
    return 'You are not authorized to perform this action.';
  }
  if (message.includes('fetch') || message.includes('network')) {
    return 'Network unavailable. Check your connection and try again.';
  }
  return 'The inventory operation could not be completed. No stock was changed.';
}

export function getShiftErrorMessage(error: unknown): string {
  const raw = readErrorMessage(error);
  const message = raw.toLowerCase();
  if (message.includes('invalid input syntax for type bigint')) {
    return 'The server could not read a stock quantity. Ask the Owner to apply the remittance update, then retry.';
  }
  if (message.includes('half-step inventory quantities are not enabled') || message.includes('until half-step stock ops are enabled')) {
    return 'Half quantities are not enabled yet. Ask the Owner to check the stock settings.';
  }
  if (message.includes('invalid waste quantity') || message.includes('exact half-steps')) {
    return 'Review the waste quantities.';
  }
  if (message.includes('waste exceeds available stock')) {
    return 'Waste exceeds available stock. Review the waste quantities.';
  }
  if (message.includes('selected stock cannot be returned') || message.includes('product outside this shift')) {
    return 'A selected item can no longer be returned. Refresh and review your selection.';
  }
  if (message.includes('archived products cannot')) {
    return 'A product in this shift is archived. Refresh the stock list and review your selection.';
  }
  if (message.includes('already closed with different details') || message.includes('shift already finalized')) {
    return 'This shift has already been submitted. Refresh its remittance details before trying again.';
  }
  if (message.includes('unfinished cart')) return 'Clear the unfinished cart before ending the shift.';
  if (message.includes('sale confirmation')) return 'Finish the sale confirmation before ending the shift.';
  if (message.includes('cashier access') || message.includes('unable to access')) return 'You are not authorized to use this shift.';
  if (message.includes('assigned branch') || message.includes('inactive or invalid')) return 'Your assigned branch is unavailable. Contact the owner.';
  if (message.includes('pending inventory') || message.includes('complete pending inventory')) {
    return 'Complete pending remittance before starting a new shift.';
  }
  if (message.includes('another selling session')) {
    return 'Another selling session is already active for this branch.';
  }
  if (message.includes('final close already completed') || message.includes('start again next business day')) {
    return "Today's shift is already closed. Start again next business day.";
  }
  if (message.includes('remittance is already complete') || message.includes('already complete')) {
    return "This shift remittance is already complete.";
  }
  if (message.includes('frozen until pending') || message.includes('frozen after final close')) {
    return 'Branch stock is frozen for today until remittance is finished or the next business day.';
  }
  if (message.includes('reopen reason') || message.includes('reopen pos is only')) {
    return 'Reopen POS is available after you finish today’s remittance. Enter a reason of at least 8 characters.';
  }
  if (message.includes('already closed')) return 'This shift is already closed.';
  if (message.includes('different cash') || message.includes('different inventory')) {
    return 'This shift was already finalized with different counts. Review the saved remittance.';
  }
  if (message.includes('already been reconciled')) return 'This shift has already been reconciled.';
  if (message.includes('does not require reconciliation')) {
    return 'This historical shift does not require reconciliation.';
  }
  if (message.includes('actual remaining is required') || message.includes('every close product')) {
    return 'Enter the physical remaining quantity for every product.';
  }
  if (message.includes('main-tracked only') || message.includes('booth close does not count kg')) {
    return 'KG inventory is tracked at the Main Branch only. Enter 0 remaining and 0 waste for KG products.';
  }
  if (message.includes('kg discrepancy note is required')) {
    return 'Enter a discrepancy note for this KG product.';
  }
  if (message.includes('whole') || message.includes('piece') || message.includes('pcs')) {
    return 'Use whole pieces only for stock counts and waste.';
  }
  if (message.includes('changed unexpectedly') || message.includes('system stock')) {
    return 'Stock changed during close. Refresh and review your counts.';
  }
  if (
    message.includes('actual cash')
    || message.includes('cash amount')
    || message.includes('blank')
    || message.includes('malformed')
  ) {
    return 'Enter actual cash with at most two decimals. Zero is allowed. Leave nothing blank.';
  }
  if (message.includes('finalize cashier shift') || message.includes('use finalize')) {
    return 'Finish inventory and cash remittance using Complete End Shift.';
  }
  if (message.includes('only a closed shift')) return 'Only a closed shift can be reconciled later.';
  if (message.includes('fetch') || message.includes('network') || message.includes('timeout')) {
    return 'Network unavailable. Check your connection and try again.';
  }
  return 'The shift could not be updated. Please try again.';
}

export type CheckoutFailure = {
  message: string;
  preserveRequest: boolean;
};

/** Keeps an identical idempotent request available when the outcome is unknown or retryable. */
export function getCheckoutFailure(error: unknown): CheckoutFailure {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
  const message = readErrorMessage(error).toLowerCase();
  if (
    code === 'PGRST202'
    || code === 'PGRST205'
    || message.includes('could not find the function')
    || message.includes('could not find the table')
  ) {
    return {
      message: 'The server could not accept this checkout request. Ask support to verify app and database compatibility before trying again.',
      preserveRequest: false,
    };
  }
  const definitivelyRejected = ['22023', '42501', '23514', '22003'].includes(code)
    || (code === '55000' && message.includes('frozen'));
  return definitivelyRejected
    ? {
        message: `${getInventoryErrorMessage(error)} Review the order and try again.`,
        preserveRequest: false,
      }
    : {
        message: 'Confirmation could not be verified. Retry this same order before making changes.',
        preserveRequest: true,
      };
}

export function getEmployeeErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();
  if (message.includes('already registered') || message.includes('already been registered') || message.includes('unique')) return 'That email is already registered.';
  if (
    message.includes('unfinished shift')
    || message.includes('remittance')
    || message.includes('active shift')
  ) {
    return 'Employee has an unfinished shift or remittance. Complete reconciliation before changing branch, role, or active status.';
  }
  if (message.includes('selling branch') || message.includes('assigned branch')) return 'Select an active selling branch.';
  if (message.includes('password')) return 'Enter exactly six digits for the PIN.';
  if (message.includes('owner access') || message.includes('unauthorized') || message.includes('permission')) return 'Only an active Owner can manage employees.';
  if (message.includes('not found')) return 'Employee account was not found.';
  if (message.includes('fetch') || message.includes('network') || message.includes('failed to send')) return 'Network unavailable. Check your connection and try again.';
  return 'The employee operation could not be completed. Please try again.';
}

export function getArchiveErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();
  if (message.includes('verification failed')) return 'Archive verification failed. No data was deleted.';
  if (message.includes('delete archived data')) return 'Type DELETE ARCHIVED DATA to confirm cleanup.';
  if (message.includes('exported and verified') || message.includes('save a copy')) {
    return 'Export and verify the archive before cleaning old records.';
  }
  if (message.includes('older than 90 days')) return 'There are no detailed sales older than 90 days.';
  if (message.includes('already been cleaned')) return 'This archive has already been cleaned.';
  if (message.includes('not found')) return 'Archive record was not found.';
  if (message.includes('owner access') || message.includes('unauthorized') || message.includes('permission')) {
    return 'Only an active Owner can archive or clean detailed sales.';
  }
  if (isNetworkError(message)) return 'Unable to connect. Check your internet connection and try again.';
  return 'The archive operation could not be completed. No data was deleted.';
}

const CERTAIN_DRINK_FAILURES = [
  'already exists',
  'products_name_unique_ci',
  'different drink purchase',
  'pending remittance',
  'frozen until pending',
  'frozen after final close',
  'created for another branch',
  'cashier access',
  'unauthorized',
  'not authorized',
  '42501',
  'selling price',
  '2 to 120',
  'half-step',
  'whole numbers',
  'quantity is out of range',
  'valid stock quantity',
  'branch assignment',
  'selling branch',
  'invalid confirmation key',
];

/** A drink create whose outcome is not a definite server rejection. Retry must reuse the same payload. */
export function isUncertainCashierDrinkError(error: unknown): boolean {
  const message = readErrorMessage(error).toLowerCase();
  if (!message || isNetworkError(message) || message.includes('timeout') || message.includes('aborted')) return true;
  return !CERTAIN_DRINK_FAILURES.some((part) => message.includes(part));
}

/** Cashier drink creation. Does not describe an existing product as assigned to this branch. */
export function getCashierDrinkErrorMessage(error: unknown): string {
  const message = readErrorMessage(error).toLowerCase();
  if (message.includes('already exists') || message.includes('products_name_unique_ci')) {
    return 'A product with this name already exists. It was not added to your branch.';
  }
  if (message.includes('different drink purchase')) {
    return 'This attempt was already saved with different details. Return to Local Purchase and look for the drink before trying again. No extra stock was added.';
  }
  if (message.includes('frozen until pending')) {
    return 'Complete the pending remittance before creating a drink. No drink was created.';
  }
  if (message.includes('frozen after final close')) {
    return 'This branch is already closed for today. Create the drink on the next business day. No drink was created.';
  }
  if (message.includes('created for another branch')) {
    return 'This drink was created for another branch. It was not added to your current branch.';
  }
  if (message.includes('pending remittance')) return 'Complete pending remittance before creating a drink.';
  if (
    message.includes('cashier access')
    || message.includes('unauthorized')
    || message.includes('not authorized')
    || message.includes('42501')
  ) {
    return 'You are not authorized to create a drink.';
  }
  if (message.includes('selling price')) return 'Enter a price above 0.';
  if (message.includes('2 to 120')) return 'Use 2 to 120 characters.';
  if (
    message.includes('half-step')
    || message.includes('whole numbers')
    || message.includes('valid stock quantity')
    || message.includes('quantity is out of range')
  ) {
    return 'Enter a valid quantity.';
  }
  if (message.includes('branch assignment') || message.includes('selling branch')) {
    return 'Your assigned branch cannot create drinks.';
  }
  if (message.includes('invalid confirmation key')) return 'The confirmation key is invalid. Start the drink again.';
  if (isUncertainCashierDrinkError(error)) {
    return 'The result is uncertain. Retry sends the same name, price, and quantity so stock is not added twice.';
  }
  return 'The drink could not be created. No stock was added.';
}
