-- SOURCE ONLY: root executes only on the manifest-verified disposable target.
-- Even a zero-row DELETE must enter exclusive admission before row processing.
delete from public.scope_grants where false;
