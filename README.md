# Terroir

Wine inventory for restaurants: receiving, cellar, counts and import. Next.js, TypeScript and Supabase.

This is a working repository, not a finished product. No licence is granted: all rights reserved.

## Run locally

- Node 24 and pnpm 10.
- `pnpm install`
- `bash scripts/local/candidate-env.sh pnpm exec tsc --noEmit`
- `bash scripts/local/candidate-env.sh pnpm exec vitest run`

Commands run through `scripts/local/candidate-env.sh` so that no hosted database key reaches a test.

What is open and what comes next: [docs/NEXT.md](docs/NEXT.md).
