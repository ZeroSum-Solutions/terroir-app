# Terroir

Wine software for restaurants, collectors and wine lovers. Restaurants can receive, store, count and import wine today; the consumer side is being built. Next.js, TypeScript and Supabase.

This is a working repository, not a finished product. No licence is granted: all rights reserved.

## Run locally

- Node 24 and pnpm 10.
- `pnpm install`
- `bash scripts/local/candidate-env.sh pnpm exec tsc --noEmit`
- `bash scripts/local/candidate-env.sh pnpm exec vitest run`

To use it in a browser you also need Docker, the Supabase CLI and `psql`. On a machine that has no local stack yet:

- `pnpm db:bootstrap` starts an empty local database and applies every migration.
- `pnpm demo:restaurant provision` adds an invented restaurant. It says where its sign-ins are.
- `bash scripts/local/dev-local.sh` starts the app on `http://127.0.0.1:3140`.
- `bash scripts/local/candidate-env.sh pnpm exec playwright install chromium`, once, and then
  `pnpm verify:phase e2e/pilot-feed.test.ts` runs a browser journey. Stop the app first: the journey starts its own.

The local database is shared by every checkout on the machine. [docs/runbooks/local-stack.md](docs/runbooks/local-stack.md)
has the other journeys, and what to do when a command refuses.

Commands run through `scripts/local/candidate-env.sh` so that no hosted database key reaches a test.

What is open and what comes next: [docs/NEXT.md](docs/NEXT.md).

## Settings

`.env.example` lists every setting the app reads, with empty values. To run the app with real ones, copy
`.env.local.example` to `.env.local` and fill in what you need. Git ignores that file. Never commit it.

Move `.env.local` out of the folder before you run a command through `candidate-env.sh`, which refuses to start while it is there.
