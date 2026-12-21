import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import vm from 'node:vm';

function loadTsModule(sourcePath) {
  const source = readFileSync(sourcePath, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: sourcePath,
  });
  const module = { exports: {} };
  vm.runInNewContext(
    outputText,
    {
      module,
      exports: module.exports,
      require: createRequire(path.resolve(sourcePath)),
    },
    { filename: sourcePath }
  );
  return module.exports;
}

const { changeEmailSchema } = loadTsModule('src/features/profile/changeEmailSchema.ts');
const { getChangeEmailErrorMessage } = loadTsModule('src/lib/errors.ts');
const { canChangeOwnEmail } = loadTsModule('src/features/auth/roles.ts');

function issues(currentEmail, values) {
  const result = changeEmailSchema(currentEmail).safeParse(values);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

assert.deepEqual(issues('owner@example.com', {
  current_password: '654321',
  new_email: 'owner-new@example.com',
  confirm_email: 'owner-new@example.com',
}), []);

assert.deepEqual(issues('owner@example.com', {
  current_password: '654321',
  new_email: '  owner-new@example.com  ',
  confirm_email: 'owner-new@example.com',
}), []);

assert.ok(issues('owner@example.com', {
  current_password: '',
  new_email: 'owner-new@example.com',
  confirm_email: 'owner-new@example.com',
}).some((message) => message.includes('Current PIN is required.')));

assert.ok(issues('owner@example.com', {
  current_password: '654321',
  new_email: 'not-an-email',
  confirm_email: 'not-an-email',
}).some((message) => message.includes('Enter a valid email address.')));

const mismatch = issues('owner@example.com', {
  current_password: '654321',
  new_email: 'a@example.com',
  confirm_email: 'b@example.com',
});
assert.ok(mismatch.some((message) => message.includes('Emails do not match.')));

assert.ok(issues('owner@example.com', {
  current_password: '654321',
  new_email: 'owner@example.com',
  confirm_email: 'owner@example.com',
}).some((message) => message.includes('New email must be different from the current email.')));

assert.ok(issues('Owner@Example.com', {
  current_password: '654321',
  new_email: 'owner@example.com',
  confirm_email: 'owner@example.com',
}).some((message) => message.includes('New email must be different from the current email.')));

assert.equal(
  getChangeEmailErrorMessage(new Error('Invalid login credentials')),
  'Current PIN is incorrect.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('Current PIN is incorrect.')),
  'Current PIN is incorrect.'
);
assert.equal(
  getChangeEmailErrorMessage({ message: 'Auth session missing' }),
  'Your session has expired. Sign in again.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('Unauthorized: email changes are limited to the Owner and Main Branch Manager.')),
  'You are not authorized to change this email.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('A user with this email address has already been registered')),
  'That email is already registered.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('email_exists')),
  'That email is already registered.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('Email update service is currently unavailable. Please try again later.')),
  'Email update service is currently unavailable. Please try again later.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('Unable to validate email address: invalid format')),
  'Enter a valid email address.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('TypeError: Failed to fetch')),
  'Unable to connect. Check your internet connection and try again.'
);
assert.equal(
  getChangeEmailErrorMessage(new Error('unexpected gotrue stack at AuthApiError')),
  'The email could not be changed. Please try again.'
);

const secret = 'SuperSecretPassword!42';
const leaked = getChangeEmailErrorMessage(new Error(`Invalid login credentials for ${secret}`));
assert.equal(leaked, 'Current PIN is incorrect.');
assert.equal(leaked.includes(secret), false);

assert.equal(canChangeOwnEmail({ role: 'owner', branch: null }), true);
assert.equal(canChangeOwnEmail({ role: 'manager', branch: { is_main_branch: true } }), true);
assert.equal(canChangeOwnEmail({ role: 'manager', branch_id: 'x', branch: { is_main_branch: false } }), false);
assert.equal(canChangeOwnEmail({ role: 'cashier', branch: { is_main_branch: false } }), false);

const service = readFileSync('src/services/accountService.ts', 'utf8');
assert.match(service, /export async function changeOwnEmail\(currentPassword: string, newEmail: string\)/);
assert.match(service, /assert_can_change_own_email/);
assert.match(service, /supabase\.functions\.invoke\('change-own-email'/);
assert.match(service, /supabase\.auth\.refreshSession/);
assert.doesNotMatch(service, /supabase\.auth\.updateUser\(\{\s*email:/);
assert.equal(service.includes('userId'), false);
assert.equal(service.includes('user_id'), false);
assert.equal(service.includes('employeeId'), false);
assert.equal(service.includes('updateUserById'), false);
assert.equal(service.includes('service_role'), false);
assert.equal(service.includes('console.log'), false);
assert.equal(service.includes('end_cashier_shift'), false);
assert.equal(service.includes('confirm_sale'), false);
assert.equal(service.includes('branch_inventory'), false);
assert.equal(service.includes('.from(\'profiles\')'), false);

const form = readFileSync('src/features/profile/ChangeEmailForm.tsx', 'utf8');
assert.equal(form.includes('console.log'), false);
assert.equal(form.includes('user_id'), false);
assert.equal(form.includes('userId'), false);
assert.match(form, /<PinField/);
assert.match(readFileSync('src/components/PinField.tsx', 'utf8'), /secureTextEntry=\{!revealed\}/);
assert.match(form, /Your email has been updated\./);
assert.doesNotMatch(form, /Verification has been sent/);

const account = readFileSync('app/(owner)/owner/profile.tsx', 'utf8');
assert.match(account, /canChangeOwnEmail/);
assert.match(account, /Change email/);
assert.doesNotMatch(account, /Waiting for verification/);
// Change email is a popup (ChangeEmailForm in a BottomSheet), gated by canChangeOwnEmail,
// not a separate routed screen — the standalone route + EmailChangeGuard were removed.
assert.match(account, /ChangeEmailForm/);
assert.match(account, /const emailSheet = useSheetGuard\(\);/);

const managerAccount = readFileSync('app/(manager)/manager/profile.tsx', 'utf8');
assert.match(managerAccount, /canChangeOwnEmail/);
assert.match(managerAccount, /ChangeEmailForm/);
assert.match(managerAccount, /const emailSheet = useSheetGuard\(\);/);

assert.equal(existsSync('app/(owner)/owner/change-email.tsx'), false);
assert.equal(existsSync('app/(manager)/manager/change-email.tsx'), false);
assert.equal(existsSync('app/(cashier)/cashier/change-email.tsx'), false);
assert.equal(existsSync('src/features/auth/EmailChangeGuard.tsx'), false);

const edgeFn = readFileSync('supabase/functions/change-own-email/index.ts', 'utf8');
assert.match(edgeFn, /authClient\.auth\.getUser\(token\)/);
assert.match(edgeFn, /profile\.role === 'owner'/);
assert.match(edgeFn, /is_main_branch === true/);
assert.match(edgeFn, /signInWithPassword/);
assert.match(edgeFn, /signOut\(\{\s*scope:\s*'local'\s*\}\)/);
assert.match(edgeFn, /updateUserById\(user\.id,\s*\{\s*email:\s*newEmail,\s*email_confirm:\s*true/);
assert.doesNotMatch(edgeFn, /body\.userId|body\.user_id|body\.employeeId/);
assert.match(readFileSync('supabase/config.toml', 'utf8'), /\[functions\.change-own-email\][\s\S]{0,160}verify_jwt = false/);

const migration = readFileSync('supabase/migrations/20260912120000_milestone_11_1_change_own_email.sql', 'utf8');
assert.match(migration, /is_owner\(\) or public\.is_main_branch_manager\(\)/);
assert.equal(migration.includes('service_role'), false);

console.log('Change-email tests passed: validation, authorization, PIN-only Edge Function update, no target user id, and instant confirmation.');
