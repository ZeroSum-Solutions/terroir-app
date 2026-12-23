import { physicalPost } from "@/adapters/pilot/physical-api";
/** A write-off and a whole-bottle sale are taken here; the undo of one is not, because no screen offers it yet. */
export async function POST(request: Request) {
  return physicalPost(request, ["service", "materialize", "write_off"], operation => operation.action !== "write_off" || operation.command.kind !== "undo");
}
