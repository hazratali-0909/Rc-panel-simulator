/* RC Panel Simulator - Supabase settings.
   Project: brhjrbxuacbplhmemwin. Paste its publishable (anon) key from Supabase -> Project Settings -> API keys.
   The anon (public) key is safe to put here: the data is protected by the
   row-level-security rules in supabase-setup-simulator.sql (only emails in the team table can read). */
globalThis.SIM_CONFIG = {
  SUPABASE_URL: 'https://brhjrbxuacbplhmemwin.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_xsLcQ3MFeQRfnGQ5347few_D0ukwV1_',
  BUCKET: 'simulator',          // private bucket with the firmware files (folder fw/)
};
