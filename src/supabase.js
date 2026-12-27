// Set these to the Supabase Project URL and public anon/publishable key. Never use service_role here.
const SUPABASE_URL="https://YOUR_PROJECT_REF.supabase.co";
const SUPABASE_ANON_KEY="YOUR_SUPABASE_ANON_OR_PUBLISHABLE_KEY";
window.sb=window.supabase.createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{auth:{persistSession:true,autoRefreshToken:true}});