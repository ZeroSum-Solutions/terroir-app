import { physicalPost } from "@/adapters/pilot/physical-api";
export async function POST(request: Request) { return physicalPost(request, ["service", "materialize", "write_off", "comp"]); }
