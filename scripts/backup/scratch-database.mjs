// What restore-drill's prepareScratchDatabase() runs in the throwaway database before a dump
// goes into it. The password travels in the child's environment: a command line can be read
// by every process on the machine.

/** The environment of a docker child that receives `name` through a bare `-e name` flag. */
export function dockerEnv(name, value) {
  return { ...process.env, [name]: value };
}

/** The docker arguments for one quiet psql call inside the container, as its superuser. */
export function containerPsqlArgs(container) {
  return ["exec", "-e", "PGPASSWORD", container, "psql", "-U", "supabase_admin", "-d", "postgres",
    "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"];
}

// The Supabase Postgres image bootstraps a handful of its own event
// triggers (PostgREST schema-cache reload, pg_graphql/pg_cron/pg_net access
// hooks) that are not part of the dump's own object graph. `pg_restore
// --clean` computes its DROP order from the archive alone, so it can try to
// drop a function these image-bootstrapped triggers still depend on before
// dropping the trigger itself. Clearing them first — while leaving any
// triggers that truly belong to an installed extension alone, since those
// must be dropped (or left) as a unit with the extension — gives the dump's
// own CREATE statements a clean slate to restore the production definitions
// into. The runbook's recovery steps repeat this statement; a contract keeps them equal.
export const DROP_EVENT_TRIGGERS_SQL = `do $$
declare t record;
begin
  for t in
    select evt.evtname
    from pg_event_trigger evt
    where not exists (
      select 1
      from pg_depend d
      where d.classid = 'pg_event_trigger'::regclass
        and d.objid = evt.oid
        and d.deptype = 'e'
    )
  loop
    execute format('drop event trigger if exists %I', t.evtname);
  end loop;
end $$;`;

/**
 * Keeps pg_cron from running the app's own scheduled jobs in the restored copy: the hourly
 * cleanup deletes old rows, which would make a good backup look damaged. Runs before the
 * restore, while no job exists yet. A session picks up a reloaded setting between
 * statements, so the pause comes before the read.
 */
export const PAUSE_JOBS_ARGS = [
  "-c", "alter system set cron.launch_active_jobs = off", "-c", "select 'reloaded ' || pg_reload_conf()",
  "-c", "select pg_sleep(2)", "-c", "show cron.launch_active_jobs",
];

/** Reads the setting back from the output of PAUSE_JOBS_ARGS. Anything but "off" stops the run. */
export function assertJobsPaused(output) {
  if (String(output).trim().split("\n").at(-1) !== "off") {
    throw new Error("The throwaway database could not switch off its scheduled jobs, so nothing was restored: they could change the copy.");
  }
}
