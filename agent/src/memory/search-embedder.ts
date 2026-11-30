import OpenAI from 'openai';
import type { readMemoryConfig } from '../memory-config.js';
import { assertEmbeddingVector } from '../memory.js';

/** Mem0's public custom-embedder port; retries belong exclusively to Backend. */
export function createSearchEmbedder(
  config: ReturnType<typeof readMemoryConfig>,
  options: { fetch?: typeof globalThis.fetch } = {},
) {
  const openai = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.embeddingBaseUrl,
    maxRetries: 0,
    timeout: 15_000,
    ...options,
  });
  const embedQuery = async (text: string) => {
    const response = await openai.embeddings.create({
      model: config.model,
      dimensions: config.dimension,
      input: text,
      encoding_format: 'float',
    });
    const vector = response.data[0]?.embedding;
    assertEmbeddingVector(vector, config.dimension);
    return vector;
  };
  return { embedQuery, embedDocuments: (texts: string[]) => Promise.all(texts.map(embedQuery)) };
}
