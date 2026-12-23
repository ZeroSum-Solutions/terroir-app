import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";

const CHUNK_BYTES = 4 * 1024 * 1024;

/** SHA-256 of a file read in chunks: reading it whole fails above 2 GiB. */
export function sha256File(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  const descriptor = openSync(file, "r");
  try {
    for (;;) {
      const read = readSync(descriptor, buffer, 0, CHUNK_BYTES, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(descriptor);
  }
  return hash.digest("hex");
}

/** Size and SHA-256, the two facts the manifest records for each file. */
export function fileEvidence(file) {
  return { bytes: statSync(file).size, sha256: sha256File(file) };
}
