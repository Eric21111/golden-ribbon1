import type { Session } from '@supabase/supabase-js';
import { useQuery, useQueryClient, type QueryObserverResult } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';

import { clearDeliveredNotifications } from '@/features/notifications/pushNotifications';
import { registerThisDeviceForPush, unregisterThisDeviceForPush } from '@/features/notifications/pushRegistration';
import { queryKeys } from '@/lib/queryKeys';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { getMyProfile } from '@/services/profileService';
import { useCartStore } from '@/stores/cartStore';
import { useCheckoutStore } from '@/stores/checkoutStore';
import type { ProfileWithBranch } from '@/types/models';

interface AuthContextValue {
  session: Session | null;
  profile: ProfileWithBranch | null;
  isLoading: boolean;
  profileError: Error | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  retryProfile: () => Promise<QueryObserverResult<ProfileWithBranch, Error>>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const queryClient = useQueryClient();
  const userId = session?.user.id ?? '';

  useEffect(() => {
    let mounted = true;
    let authEventReceived = false;
    const applySession = (nextSession: Session | null) => {
      const nextUserId = nextSession?.user.id ?? null;
      if (useCheckoutStore.getState().userId !== nextUserId) {
        queryClient.clear();
        useCartStore.getState().clearCart();
      }
      useCheckoutStore.getState().activateUser(nextUserId);
      setSession(nextSession);
      setSessionLoading(false);
    };

    void supabase.auth.getSession().then(({ data }) => {
      if (mounted && !authEventReceived) applySession(data.session);
    });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      authEventReceived = true;
      if (mounted) applySession(nextSession);
    });

    return () => {
      mounted = false;
      subscription.subscription.unsubscribe();
    };
  }, [queryClient]);

  const profileQuery = useQuery({
    queryKey: queryKeys.profile(userId),
    queryFn: ({ signal }) => getMyProfile(userId, signal),
    enabled: Boolean(userId) && isSupabaseConfigured,
    retry: false,
    retryOnMount: false,
    refetchOnReconnect: query => query.state.status !== 'error',
    refetchOnWindowFocus: false,
    staleTime: 0,
    refetchInterval: query => query.state.status === 'success' ? 10_000 : false,
  });

  const branchId = profileQuery.data?.branch_id ?? null;
  const role = profileQuery.data?.role;
  const isActive = profileQuery.data?.is_active;
  useEffect(() => {
    if (!userId) return;
    void queryClient.invalidateQueries({ queryKey: ['inventory'] });
    void queryClient.invalidateQueries({ queryKey: ['inventory-movements'] });
    void queryClient.invalidateQueries({ queryKey: ['transfers'] });
    void queryClient.invalidateQueries({ queryKey: ['cashier-pending-transfers'] });
    void queryClient.invalidateQueries({ queryKey: ['stock-returns'] });
    void queryClient.invalidateQueries({ queryKey: ['return-inventory'] });
    void queryClient.invalidateQueries({ queryKey: ['shifts'] });
  }, [userId, branchId, role, isActive, queryClient]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!/^[0-9]{6}$/.test(password)) throw new Error('Enter exactly six digits.');
    if (!isSupabaseConfigured) throw new Error('Supabase is not configured. Add the values from .env.example.');
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    if (error) throw error;
  }, []);

  const signOut = useCallback(async () => {
    if (useCheckoutStore.getState().pending) throw new Error('Wait for the checkout request to finish before logging out.');
    // Needs the current session, so it runs before sign-out; bounded and never blocks logging out.
    await unregisterThisDeviceForPush();
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) {
      void registerThisDeviceForPush().catch(() => undefined);
      throw error;
    }
    void clearDeliveredNotifications();
    // Unverified requests remain in the per-user journal and resume after signing back in.
    useCheckoutStore.getState().activateUser(null);
    setSession(null);
    queryClient.clear();
    useCartStore.getState().clearCart();
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      profile: profileQuery.data ?? null,
      isLoading: sessionLoading || (Boolean(session) && profileQuery.isLoading),
      profileError: profileQuery.error,
      signIn,
      signOut,
      retryProfile: profileQuery.refetch,
    }),
    [profileQuery.data, profileQuery.error, profileQuery.isLoading, profileQuery.refetch, session, sessionLoading, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used within AuthProvider.');
  return value;
}
