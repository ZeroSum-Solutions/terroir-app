import type { EmbeddingPort } from "@/domains/wine-knowledge/embedding-port";

const DIMENSIONS = 64;

/** FNV-1a: the same word lands in the same place on every machine and every run. */
function hash(word: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) value = Math.imul(value ^ word.charCodeAt(i), 0x01000193) >>> 0;
  return value;
}

/** A local stand-in that counts words. It understands nothing, calls nothing and is for tests only. */
export function createFakeEmbedding(): EmbeddingPort {
  return {
    id: "fake-word-count-v1",
    async embed(texts, signal) {
      signal?.throwIfAborted();
      return texts.map(text => {
        const vector = new Array<number>(DIMENSIONS).fill(0);
        for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) vector[hash(word) % DIMENSIONS] += 1;
        return vector;
      });
    },
  };
}
