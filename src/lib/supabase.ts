import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Supabase configuration is missing from the environment.');
}

// detectSessionInUrl is disabled because the recovery link's token fragment is
// combined with the hash-route fragment and cannot be auto-detected. The reset
// page verifies the tokens explicitly via supabase.auth.setSession.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { detectSessionInUrl: false },
});
