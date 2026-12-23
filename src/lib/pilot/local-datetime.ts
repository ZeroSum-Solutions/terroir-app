/** A saved ISO time as the value a datetime-local field shows, in this browser's time zone. */
export function toLocalInput(iso: string) {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return "";
  const d = new Date(t);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  // A four-digit year keeps the field filled while someone is still typing it (0002, 0020, 0202).
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The field's local time as an ISO time with an offset, which the server requires. */
export function fromLocalInput(value: string) {
  const t = Date.parse(value);
  return value && !Number.isNaN(t) ? new Date(t).toISOString() : "";
}
