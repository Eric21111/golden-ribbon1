// End Shift invoke errors stay distinct and never echo a PIN, token, or key.
import assert from 'node:assert/strict';
import { loadTs } from './_load_ts.mjs';

const calls = [];
let outcome = { data: { status: 'pending', message: 'Count the remaining stock.' }, error: null };
const shift = loadTs('src/services/shiftService.ts', {
  '@/lib/supabase': {
    supabase: {
      functions: { invoke: async (name, options) => { calls.push({ name, options }); return outcome; } },
      rpc: async () => { throw new Error('stock lookup should not run'); },
    },
  },
});

const pin = '012345';
const shiftId = '10000000-0000-4000-8000-000000000001';

function http(status, message) {
  return {
    name: 'FunctionsHttpError',
    message: 'Edge Function returned a non-2xx status code',
    context: new Response(JSON.stringify({ message }), { status, headers: { 'Content-Type': 'application/json' } }),
  };
}

const started = await shift.beginCashierShiftClose(shiftId, pin);
assert.equal(started.status, 'pending');
assert.equal(calls[0].name, 'confirm-end-shift');
assert.equal(calls[0].options.body.credential, pin);
assert.equal(JSON.stringify(started).includes(pin), false);

outcome = { data: null, error: http(403, 'Incorrect six-digit PIN.') };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), /Incorrect six-digit PIN/);

outcome = { data: null, error: http(401, 'Sign in again.') };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), /Sign in again/);

outcome = { data: null, error: http(409, 'Unable to start closing this shift. Refresh its status.') };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), /Unable to start closing this shift/);

outcome = { data: null, error: http(503, 'Could not confirm End Shift. Refresh the shift status before retrying.') };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), /Could not confirm End Shift/);

outcome = { data: null, error: http(400, `PIN ${pin} was rejected`) };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), (error) => {
  assert.equal(error.message.includes(pin), false);
  assert.match(error.message, /six-digit PIN/);
  return true;
});

outcome = { data: null, error: http(500, 'Bearer secret-token failed') };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), (error) => {
  assert.equal(/secret-token|bearer/i.test(error.message), false);
  assert.match(error.message, /HTTP 500/);
  return true;
});

const fetchError = new Error('Failed to send a request to the Edge Function');
fetchError.name = 'FunctionsFetchError';
fetchError.context = new TypeError('Failed to fetch');
outcome = { data: null, error: fetchError };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), /Unable to reach End Shift/);

const relayError = new Error('Relay Error invoking the Edge Function');
relayError.name = 'FunctionsRelayError';
relayError.context = { region: 'ap-southeast-1' };
outcome = { data: null, error: relayError };
await assert.rejects(shift.beginCashierShiftClose(shiftId, pin), /could not be reached/);

console.log('End Shift invoke errors passed: PIN, session, shift, function, network, and relay stay distinct.');
