import { answerLabelPhoto, answerLabelWords } from "./label-http";

/** Label scan: the wines that the words of a label could mean, and the words of a photo once a reader is set up. */
export async function GET(request: Request): Promise<Response> {
  return answerLabelWords(request);
}

export async function POST(request: Request): Promise<Response> {
  return answerLabelPhoto(request);
}
