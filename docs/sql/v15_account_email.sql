-- v15: real email per account, for self-service password reset.
-- The sign-in address (auth.users.email) becomes the person's real email;
-- people still sign in with their username (login_email resolves it).

create or replace function public.set_my_email(p_email text)
returns text
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then
    raise exception 'Enter a valid email address.';
  end if;
  if v_email like '%@htms.local' then raise exception 'Enter your real email address.'; end if;
  if exists (select 1 from auth.users where lower(email) = v_email and id <> v_uid) then
    raise exception 'This email is already used by another account.';
  end if;

  update auth.users
     set email = v_email,
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         updated_at = now()
   where id = v_uid;

  update auth.identities
     set identity_data = coalesce(identity_data, '{}'::jsonb) || jsonb_build_object('email', v_email),
         updated_at = now()
   where user_id = v_uid and provider = 'email';

  update public.profiles set auth_email = v_email where id = v_uid;
  return v_email;
end $$;

revoke all on function public.set_my_email(text) from public, anon;
grant execute on function public.set_my_email(text) to authenticated;
