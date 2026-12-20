import type { TurnEvalCase } from "./turn-case";
import { CATALOG_CASES } from "./turn-catalog.cases";
import { COUNT_CASES } from "./turn-count.cases";
import { GUARD_CASES } from "./turn-guards.cases";
import { READ_CASES } from "./turn-reads.cases";
import { RECEIVING_CASES } from "./turn-receiving.cases";

/** Every scripted-model turn case, in report order. */
export const TURN_CASES: readonly TurnEvalCase[] = [...RECEIVING_CASES, ...COUNT_CASES, ...CATALOG_CASES, ...READ_CASES, ...GUARD_CASES];
