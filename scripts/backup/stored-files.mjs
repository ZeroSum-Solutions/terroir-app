// Copies stored photos and images for `backup:local`, and holds the one set of rules
// both commands use to decide whether the copied files match what the database says.
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { CANDIDATE } from "../local/candidate-target.mjs";

const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000;
const WINE_IMAGE_PREFIX = `${CANDIDATE.api}/storage/v1/object/public/wine-images/`;
const keyOf = ({ bucket, path }) => `${bucket}/${path}`;

/** A wine image address on this app's own storage; an address elsewhere is not ours to back up. */
function wineImagePath(url) {
  if (!url.startsWith(WINE_IMAGE_PREFIX)) return null;
  const raw = url.slice(WINE_IMAGE_PREFIX.length).split(/[?#]/)[0];
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Invoice, wine and catalog images named by rows that carry no digest. */
export function legacyReferences(inventory) {
  return [
    ...inventory.invoice_paths.map((path) => ({ bucket: "invoice-images", path })),
    ...inventory.wine_image_urls.map(wineImagePath).filter((path) => path !== null).map((path) => ({ bucket: "wine-images", path })),
  ];
}

/** Legacy image references with no stored file, as `bucket/path`. */
export function missingLegacy(inventory) {
  const stored = new Set(inventory.objects.map(keyOf));
  return [...new Set(legacyReferences(inventory).map(keyOf))].filter((key) => !stored.has(key)).sort();
}

/** Every photo whose size and digest the database recorded. */
const recordedPhotos = (inventory) => [
  ...inventory.photos.map((photo) => ({ ...photo, bucket: "collection-evidence" })),
  ...inventory.member_photos.map((photo) => ({ ...photo, bucket: "member-media" })),
];

/** Bottle photos and members' photos with no stored file. Checked before any copy, so the run stops early. */
export function missingPhotos(inventory) {
  const stored = new Set(inventory.objects.map(keyOf));
  return recordedPhotos(inventory).map(keyOf).filter((key) => !stored.has(key));
}

/**
 * Compares the copied files with the database. Returns plain-word failures.
 * @param {{ inventory: any, entries: { bucket: string, path: string, bytes: number, sha256: string }[], accepted?: string[] }} input
 * @returns {string[]}
 */
export function storedFileFailures({ inventory, entries, accepted = [] }) {
  const failures = [];
  const copied = new Map(entries.map((entry) => [keyOf(entry), entry]));
  const optional = inventory.optional ?? [];
  const stored = new Set([...inventory.objects, ...optional].map(keyOf));
  if (copied.size !== entries.length) failures.push("the file list names one stored file twice");
  for (const object of [...inventory.objects, ...optional.filter((left) => copied.has(keyOf(left)))]) {
    const entry = copied.get(keyOf(object));
    if (!entry) failures.push(`stored file is missing: ${keyOf(object)}`);
    else if (object.bytes !== null && object.bytes !== entry.bytes) {
      failures.push(`stored file has the wrong size: ${keyOf(object)} (${entry.bytes} bytes, the database says ${object.bytes})`);
    }
  }
  for (const key of copied.keys()) if (!stored.has(key)) failures.push(`file is not listed in the database: ${key}`);
  for (const photo of recordedPhotos(inventory)) {
    const key = keyOf(photo);
    const entry = copied.get(key);
    if (!entry) failures.push(`photo is missing: ${key}`);
    else if (entry.sha256 !== photo.sha256 || entry.bytes !== photo.bytes) {
      failures.push(`photo does not match its recorded SHA-256 and size: ${key}`);
    }
  }
  for (const key of missingLegacy(inventory)) if (!accepted.includes(key)) failures.push(`referenced image is missing: ${key}`);
  return failures;
}

/** Downloads one stored file, hashing it on the way. The key is sent as a header and never printed. */
export async function downloadObject({ bucket, path, bytes }, target, { serviceKey, fetchImpl = fetch }) {
  const label = `${bucket}/${path}`;
  const segments = label.split("/");
  // An address resolves "." and ".." before it is sent, so such a name would fetch something else with the key.
  if (segments.some((segment) => ["", ".", ".."].includes(segment))) throw new Error(`REFUSING: a stored file has an unsafe path: ${label}`);
  const encoded = segments.map(encodeURIComponent).join("/");
  let response;
  try {
    response = await fetchImpl(`${CANDIDATE.api}/storage/v1/object/authenticated/${encoded}`, {
      headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}` },
      redirect: "error", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new Error(`storage did not answer for ${label}`);
  }
  if (!response.ok || !response.body) throw new Error(`stored file is missing or unreadable: ${label} (storage answered ${response.status})`);
  const hash = createHash("sha256");
  let received = 0;
  const count = new Transform({
    transform(chunk, _encoding, done) {
      received += chunk.length;
      hash.update(chunk);
      done(bytes !== null && received > bytes ? new Error(`stored file is larger than the database says: ${label}`) : null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), count, createWriteStream(target, { flags: "wx", mode: 0o600 }));
  return { bytes: received, sha256: hash.digest("hex") };
}

/**
 * Copies every stored file in the inventory into `objects/000001` and so on. Names in
 * the archive are numbers, so a stored path can never choose where a file is written.
 */
export async function copyStoredFiles({ inventory, folder, serviceKey, fetchImpl }) {
  mkdirSync(join(folder, "objects"), { mode: 0o700 });
  const entries = [];
  for (const object of inventory.objects) {
    const file = `objects/${String(entries.length + 1).padStart(6, "0")}`;
    const evidence = await downloadObject(object, join(folder, file), { serviceKey, fetchImpl });
    entries.push({ file, bucket: object.bucket, path: object.path, ...evidence });
  }
  return entries;
}

/** A file replaced or removed while the copy ran no longer matches the snapshot. */
export function changedDuringCopy(copied, rowsNow) {
  const now = new Map(rowsNow.map((object) => [keyOf(object), object]));
  return copied.filter((object) => {
    const current = now.get(keyOf(object));
    return !current || current.id !== object.id || current.version !== object.version || current.updated_at !== object.updated_at;
  }).map(keyOf);
}
