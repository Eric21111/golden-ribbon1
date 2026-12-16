import { supabase } from '@/lib/supabase';
import type { ProfileWithBranch } from '@/types/models';

export async function getMyProfile(userId: string, signal: AbortSignal): Promise<ProfileWithBranch> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  if (signal.aborted) abort();
  const timeout = setTimeout(abort, 15_000);
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('*, branch:branches(*)')
      .eq('id', userId)
      .abortSignal(controller.signal)
      .single();
    if (controller.signal.aborted || error?.code === 'PGRST003') {
      throw new Error('Profile request timed out.');
    }
    if (error) throw error;
    return data as ProfileWithBranch;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}
