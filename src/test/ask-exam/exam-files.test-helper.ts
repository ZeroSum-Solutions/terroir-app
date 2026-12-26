import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import type { Exam } from "./score";

export const V1_SHA256 = "4c863ac76f0abb2e873bddc4db0ca7491ed670842bc1cae228987ff510c727b3";

export type Erratum = { id: string; path: string[]; kind: string; from: unknown; to: unknown; reason: string };
export type ExamV2 = Exam & { parent: { name: string; sha256: string; rule: string }; errata: Erratum[] };

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)));

export const v1Bytes = () => read("exam-v1.json");
export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const loadV1 = () => JSON.parse(v1Bytes().toString("utf8")) as Exam;
export const loadV2 = () => JSON.parse(read("exam-v2.json").toString("utf8")) as ExamV2;
