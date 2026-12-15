# Supabase setup

The server stores application records in the private `public.app_state` JSONB row,
login sessions in `public.app_sessions`, and uploaded file contents in the private
`pms-files` Storage bucket. The Supabase service-role key is used only by the
server and must never be exposed to the browser.

1. In the Supabase SQL Editor, run `supabase/migrations/20261215000000_app_storage.sql`.
2. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the Supabase project API settings.
3. Set a stable random `SESSION_SECRET` and a strong `ADMIN_PASSWORD`.
4. Add those variables to the server environment (for Vercel, add them to the project's
   Environment Variables), then deploy.

Use `.env.example` as the local variable-name reference. Do not commit populated `.env`
files or place the service-role key in any `VITE_` variable. The database starts with
the app's default data when `public.app_state` is empty; it does not automatically
import data from a previous SQLite/Upstash deployment.
