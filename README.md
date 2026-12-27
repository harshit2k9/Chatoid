# Chatoid

Supabase-powered real-time messaging application.

## Setup
1. Create a Supabase project.
2. Run `supabase/schema.sql` in the SQL Editor.
3. Set the Project URL and public anon/publishable key in `src/supabase.js`.
4. Enable email/password in Authentication and configure allowed redirect URLs.
5. Serve this folder with a static server (`python -m http.server 8000`).

Never place a service_role key in browser code. This initial rebuild includes authentication, profiles, direct conversations, realtime text messages, people search and a responsive mobile interface. Group management, attachments, receipts, presence, notifications and end-to-end encryption are not implemented yet. Do not treat this milestone as a production-secure WhatsApp replacement without further security review and testing.
