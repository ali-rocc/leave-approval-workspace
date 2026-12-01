-- The browser never calls database functions directly. Supabase grants
-- function execution to PUBLIC by default, which is inherited by anon and
-- authenticated even when tables have RLS and no policies. Remove both the
-- inherited and explicit grants, and keep future functions private by default.

revoke execute on all functions in schema public from public, anon, authenticated;

alter default privileges in schema public
  revoke execute on functions from public, anon, authenticated;
