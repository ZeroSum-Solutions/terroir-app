-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Root provides an actual different synthetic auth user, never an absent UUID.
update public.actors set auth_user_id=(current_setting('terroir.c8.race')::jsonb->>'replacementAuthUserId')::uuid
where id=(current_setting('terroir.c8.race')::jsonb->>'actorId')::uuid;
