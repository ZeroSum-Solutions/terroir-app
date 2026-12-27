// @vitest-environment node
import { describe, expect, it } from "vitest";

import { boundaryOf, PART_HEAD_MAX, readPhotoForm } from "./photo-form";

const bytes = (text: string) => Buffer.from(text, "latin1");
const EDGE = "--edge";
const DISPOSITION = "Content-Disposition: form-data; name=";
const part = (head: string, body: string) => `${EDGE}\r\n${head}\r\n\r\n${body}\r\n`;
const request = part(`${DISPOSITION}"request"`, "{}");
const photo = part(`${DISPOSITION}"photo"; filename="IMG_1.jpg"\r\nContent-Type: image/jpeg`, "\xff\xd8\r\n--edg\r\n\r\nx--edge--\r\n--\0");
const END = `${EDGE}--\r\n`;
/** What was read, as text, or null. */
const read = (form: string, boundary = "edge") => {
  const answer = readPhotoForm(bytes(form), boundary);
  return answer && [answer.request, answer.photo].map((held) => Buffer.from(held).toString("latin1"));
};
const right = ["{}", "\xff\xd8\r\n--edg\r\n\r\nx--edge--\r\n--\0"]; // only a line break in front makes an edge

describe("the form with a photo", () => {
  it("is read in either order, whatever its file is called", () => {
    expect(read(request + photo + END)).toEqual(right);
    expect(read(photo + request + END)).toEqual(right);
    expect(read(`${request}${photo}${EDGE}--`)).toEqual(right); // some programs leave out the last line break
    expect(read(`${request}${photo}${END}`.replaceAll("Content-Disposition", "content-disposition"))).toEqual(right); // others write headers in small letters
    for (const name of ["", "caf\xc3\xa9 %22x%22%0D%0A.jpg", "semi;colon=x\\.jpg", 'filename="request', "x".repeat(765)]) {
      expect(read(request + part(`${DISPOSITION}"photo"; filename="${name}"`, "7") + END), name).toEqual(["{}", "7"]);
    }
  });

  it("is what a browser makes of a request and a file", async () => {
    const form = new FormData();
    form.set("request", "caf\u00e9");
    form.set("photo", new File([Uint8Array.from([0, 13, 10, 255])], 'a"b\r\n.jpg', { type: "image/jpeg" }));
    const sent = new Response(form);
    const answer = readPhotoForm(new Uint8Array(await sent.arrayBuffer()), boundaryOf(sent.headers.get("content-type")!)!)!;
    expect([Buffer.from(answer.request).toString(), [...answer.photo]]).toEqual(["caf\u00e9", [0, 13, 10, 255]]);
  });

  it("is not copied, also when it doesn't start where its memory does", () => {
    const memory = Uint8Array.from(bytes(`123${request}${photo}${END}`));
    const answer = readPhotoForm(memory.subarray(3), "edge")!;
    expect(answer.photo.buffer).toBe(memory.buffer);
    expect(Buffer.from(answer.photo).toString("latin1")).toBe(right[1]);
  });

  it("is refused when it is cut off anywhere", () => {
    const whole = `${request}${photo}${EDGE}--`;
    for (let length = 0; length < whole.length; length += 1) expect(read(whole.slice(0, length)), `${length}`).toBeNull();
  });

  it("is refused with any other parts", () => {
    const text = part(`${DISPOSITION}"photo"`, "words");
    const file = part(`${DISPOSITION}"request"; filename="x"`, "{}");
    const other = part(`${DISPOSITION}"more"`, "1");
    const wrong = [
      "", END, request + END, photo + END, request + request + END, photo + photo + END, request + text + END, file + photo + END, request + other + END,
      request + photo + other + END, request + photo + photo + END, other + request + photo + END, request.repeat(100_000) + END,
      `\r\n${request}${photo}${END}`, `x${request}${photo}${END}`, `--Edge${request.slice(6)}${photo}${END}`, request + photo.replace("photo", "Photo") + END,
      request + photo.replace("form-data", "attachment") + END, request + photo.replace("\r\nContent-D", "\r\nx: y\r\nContent-D") + END,
    ];
    for (const form of wrong) expect(read(form), form.slice(0, 300)).toBeNull();
  });

  it("is refused when the lines above a part are long", () => {
    const named = (length: number) => { const head = `${DISPOSITION}"photo"; filename="`; return part(`${head}${"x".repeat(length - head.length - 7)}"`, "7"); };
    expect(read(request + named(PART_HEAD_MAX) + END)).toEqual(["{}", "7"]);
    expect(read(request + named(PART_HEAD_MAX + 1) + END)).toBeNull();
    const long = "%0A".repeat(1_000_000);
    const lines = "a:\r\n".repeat(1_000_000);
    for (const form of [
      request + part(`${DISPOSITION}"photo"; filename="${long}"`, "7"), request + part(`${DISPOSITION}"photo"; filename="x"\r\n${lines}`, "7"),
      part(`${DISPOSITION}"request"${";a=".repeat(1_000_000)}`, "{}") + photo,
    ]) expect(read(form + END)).toBeNull();
  });
});

it("knows a form by its content type, with one text to stand between the parts", () => {
  const types = [
    ["multipart/form-data; boundary=----WebKitFormBoundaryAbC123", "----WebKitFormBoundaryAbC123"], ["Multipart/Form-Data;boundary=\"a b\"", null],
    ["multipart/form-data; boundary=\"a,b\"", "a,b"], ["multipart/form-data; boundary=a; boundary=b", null], ["multipart/form-data; boundary=", null],
    [`multipart/form-data; boundary=${"x".repeat(70)}`, "x".repeat(70)], [`multipart/form-data; boundary=${"x".repeat(71)}`, null],
    ["multipart/form-data", null], ["multipart/mixed; boundary=x", null], ["application/json", null], ["x multipart/form-data; boundary=x", null], ["", null],
  ] as const;
  for (const [type, boundary] of types) expect(boundaryOf(type), type).toBe(boundary);
});
