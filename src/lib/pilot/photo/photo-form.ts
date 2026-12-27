/**
 * Reads the one form that a route takes a photo in: two parts, `request` with text and `photo` with a file, as every browser writes them.
 * Node's own `formData()` goes through a form byte by byte and takes any number of parts, with names of any length. A made-up one of
 * 10 MB stopped the server for seconds, or took hundreds of MB. This reader copies nothing and looks at each part once.
 */

const FORM_TYPE = /^multipart\/form-data\s*;\s*boundary="?([\w'()+,./:=?-]{1,70})"?$/i;
/** The text between the parts, from the content type, or null when this is no form. */
export const boundaryOf = (contentType: string): string | null => FORM_TYPE.exec(contentType)?.[1] ?? null;

/** The most for the lines above a part. A file name has up to 255 characters, and a browser writes up to 3 bytes for each. */
export const PART_HEAD_MAX = 4096;
/** The name of a header has no case, and the names of the two parts do. */
const PART_HEAD = /^\r\n[Cc][Oo][Nn][Tt][Ee][Nn][Tt]-[Dd][Ii][Ss][Pp][Oo][Ss][Ii][Tt][Ii][Oo][Nn]: form-data; name="(?:(request)"\r\n|(photo)"; filename=")/;

/** What the two parts hold, as views of the form, or null for any other form. */
export function readPhotoForm(bytes: Uint8Array, boundary: string): { request: Uint8Array; photo: Uint8Array } | null {
  const form = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const edge = `\r\n--${boundary}`;
  let at = edge.length - 2; // the first edge has no line break in front of it
  if (form.toString("latin1", 0, at) !== edge.slice(2)) return null;
  let request: Uint8Array | undefined, photo: Uint8Array | undefined;
  for (let part = 0; part < 2; part += 1) {
    const head = form.toString("latin1", at, at + PART_HEAD_MAX);
    const [headEnd, name] = [head.indexOf("\r\n\r\n"), PART_HEAD.exec(head)];
    const start = at + headEnd + 4;
    const end = form.indexOf(edge, start);
    if (headEnd === -1 || name === null || end === -1) return null;
    if (name[1]) request = form.subarray(start, end);
    else photo = form.subarray(start, end);
    at = end + edge.length;
  }
  return request && photo && form.toString("latin1", at, at + 2) === "--" ? { request, photo } : null;
}
