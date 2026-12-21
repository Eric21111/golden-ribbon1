import type { User } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

export type ChangeOwnEmailResult = {
  currentEmail: string;
  pendingEmail: string | null;
  confirmed: boolean;
};

export function pendingEmailFromUser(user: User | null | undefined): string | null {
  if (!user) return null;
  const pending = (user as User & { new_email?: string | null }).new_email;
  return typeof pending === 'string' && pending.trim() ? pending.trim() : null;
}

/**
 * Renames the currently authenticated account only. The server derives the
 * target from the caller's session — no id is ever sent — so one account
 * can never rename another. Role, branch, and active status are untouched.
 */
export async function changeOwnName(fullName: string): Promise<string> {
  const { data, error } = await supabase.rpc('update_own_name', { p_full_name: fullName.trim() });
  if (error) throw error;
  return data.full_name;
}

/**
 * Confirms the caller's current Auth password / PIN without changing it.
 */
export async function verifyOwnPassword(currentPassword: string): Promise<void> {
  if (!/^[0-9]{6}$/.test(currentPassword)) throw new Error('Enter exactly six digits.');
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user?.email) {
    throw new Error('Your session has expired. Sign in again.');
  }

  const { data: verified, error: verifyError } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (verifyError) throw verifyError;
  if (!verified.user || verified.user.id !== user.id) {
    throw new Error('Your session has expired. Sign in again.');
  }
}

/**
 * Changes the password of the currently authenticated Auth user only.
 * Does not accept a target user id. Passwords never leave Supabase Auth.
 */
export async function changeOwnPassword(currentPassword: string, newPassword: string): Promise<void> {
  if (!/^[0-9]{6}$/.test(newPassword)) throw new Error('Enter exactly six digits.');
  await verifyOwnPassword(currentPassword);

  const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
  if (updateError) throw updateError;
}

async function invokeChangeOwnEmail(currentPin: string, newEmail: string): Promise<{ email: string; confirmed: boolean }> {
  const { data, error } = await supabase.functions.invoke('change-own-email', {
    body: { currentPin, newEmail },
  });
  if (error) {
    const context = (error as { context?: Response }).context;
    if (context) {
      let message = '';
      try {
        const details = await context.json() as { message?: string };
        message = details.message ?? '';
      } catch {
        // Keep the original invocation error when the body is not JSON.
      }
      if (message) throw new Error(message);
      if (context.status === 404 || context.status >= 500) {
        throw new Error('Email update service is currently unavailable. Please try again later.');
      }
    }
    throw error;
  }
  const payload = (data ?? {}) as { email?: unknown; confirmed?: unknown };
  const email = typeof payload.email === 'string' && payload.email.trim() ? payload.email.trim() : newEmail;
  return { email, confirmed: payload.confirmed !== false };
}

/**
 * Updates the email of the currently authenticated Auth user immediately after
 * verifying their current 6-digit PIN server-side (no email verification code).
 * Authorization is enforced server-side for Owner / Main Branch Manager.
 */
export async function changeOwnEmail(currentPassword: string, newEmail: string): Promise<ChangeOwnEmailResult> {
  if (!/^[0-9]{6}$/.test(currentPassword)) throw new Error('Enter exactly six digits.');
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user?.email) {
    throw new Error('Your session has expired. Sign in again.');
  }

  const { error: authzError } = await supabase.rpc('assert_can_change_own_email');
  if (authzError) throw authzError;

  const nextEmail = newEmail.trim().toLowerCase();
  if (!nextEmail) {
    throw new Error('Enter a valid email address.');
  }
  if (nextEmail === user.email.trim().toLowerCase()) {
    throw new Error('New email must be different from the current email.');
  }

  const updated = await invokeChangeOwnEmail(currentPassword, nextEmail);

  const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
  let activeEmail = refreshed.user?.email?.trim() ?? '';
  if (refreshError || activeEmail.toLowerCase() !== updated.email.toLowerCase()) {
    const { data: reauthed } = await supabase.auth.signInWithPassword({
      email: updated.email,
      password: currentPassword,
    });
    activeEmail = reauthed.user?.email?.trim() || updated.email;
  }

  return {
    currentEmail: activeEmail || updated.email,
    pendingEmail: null,
    confirmed: true,
  };
}
