// The step of `pnpm demo:restaurant` that runs inside the verified live environment.
// Never run it directly: it gets its variables and marker only from
// scripts/local/demo-restaurant.mjs, and refuses anything else. Prints no password.
import { demoPath } from "./demo-restaurant-files.mjs";
import { provisionDemo, retireDemo } from "./demo-restaurant-steps";

async function main(): Promise<void> {
  const path = demoPath(process.env.HOME ?? "");
  if (process.argv[2] === "provision") await provisionDemo(path);
  else if (process.argv[2] === "retire") await retireDemo(path);
  else throw new Error("usage: demo-restaurant-run.ts provision | retire");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
