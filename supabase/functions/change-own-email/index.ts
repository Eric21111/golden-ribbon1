import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-gr-half-egg',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store',
};

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function readKey(jsonEnvName: string, legacyEnvName: string): string {
  const raw = Deno.env.get(jsonEnvName);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // Ignore malformed JSON and fall back to legacy env var.
    }
  }
  const legacy = Deno.env.get(legacyEnvName);
  if (legacy) return legacy;
  throw new Error(`Required Supabase function credential (${jsonEnvName}) is unavailable.`);
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return response(405, { message: 'Method not allowed.' });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    if (!supabaseUrl) throw new Error('Supabase URL is unavailable.');
    const publishableKey = readKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
    const secretKey = readKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');

    const token = request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return response(401, { message: 'Your session has expired. Sign in again.' });

    const clientOptions = {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    };
    const authClient = createClient(supabaseUrl, publishableKey, clientOptions);
    const adminClient = createClient(supabaseUrl, secretKey, clientOptions);

    const { data: userData, error: userError } = await authClient.auth.getUser(token);
    const user = userData.user;
    if (userError || !user?.email) {
      return response(401, { message: 'Your session has expired. Sign in again.' });
    }

    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('id, role, is_active, branch:branches(is_main_branch)')
      .eq('id', user.id)
      .maybeSingle();
    if (profileError) throw profileError;

    const branchRecord = Array.isArray(profile?.branch) ? profile.branch[0] : profile?.branch;
    const isAuthorized = Boolean(
      profile?.is_active
      && (profile.role === 'owner' || (profile.role === 'manager' && branchRecord?.is_main_branch === true)),
    );
    if (!isAuthorized) {
      return response(403, {
        message: 'Unauthorized: email changes are limited to the Owner and Main Branch Manager.',
      });
    }

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return response(400, { message: 'Invalid request payload.' });
    }

    const currentPin = typeof body.currentPin === 'string' ? body.currentPin : '';
    const newEmail = typeof body.newEmail === 'string' ? body.newEmail.trim().toLowerCase() : '';
    const currentEmail = user.email.trim().toLowerCase();

    if (!/^[0-9]{6}$/.test(currentPin)) {
      return response(400, { message: 'Enter exactly six digits.' });
    }
    if (!newEmail || newEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
      return response(400, { message: 'Enter a valid email address.' });
    }
    if (newEmail === currentEmail) {
      return response(400, { message: 'New email must be different from the current email.' });
    }

    const challenge = await authClient.auth.signInWithPassword({
      email: user.email,
      password: currentPin,
    });
    if (challenge.error || challenge.data.user?.id !== user.id) {
      const rateLimited = challenge.error?.status === 429;
      return response(rateLimited ? 429 : 403, {
        message: rateLimited
          ? 'Too many email-change attempts. Please try again later.'
          : 'Current PIN is incorrect.',
      });
    }
    // Dispose only the temporary verification session so the user's device session stays active.
    await authClient.auth.signOut({ scope: 'local' });

    const { data: updated, error: updateError } = await adminClient.auth.admin.updateUserById(user.id, {
      email: newEmail,
      email_confirm: true,
    });
    if (updateError) {
      const lower = updateError.message.toLowerCase();
      if (
        updateError.code === 'email_exists'
        || lower.includes('already')
        || lower.includes('duplicate')
      ) {
        return response(409, { message: 'That email is already registered.' });
      }
      if (lower.includes('invalid') || lower.includes('validate email')) {
        return response(400, { message: 'Enter a valid email address.' });
      }
      if (updateError.status === 429 || lower.includes('rate limit')) {
        return response(429, { message: 'Too many email-change attempts. Please try again later.' });
      }
      return response(400, { message: 'The email could not be changed. Please try again.' });
    }

    return response(200, {
      email: updated.user?.email ?? newEmail,
      confirmed: true,
    });
  } catch (error) {
    console.error('Change own email failed.', error instanceof Error ? error.message : 'Unknown error');
    return response(503, { message: 'Email update service is currently unavailable. Please try again later.' });
  }
});
