// DeepSeek behind the same LLM interface: OpenAI-compatible chat completions in
// JSON mode, streamed so the site still shows the model thinking. DeepSeek has
// no schema-constrained decoding, so the JSON Schema rides in the system prompt
// and every answer is validated with zod (one retry on a miss, like Anthropic).
import { z } from 'zod';
import { llmProvider } from './env.js';
import { AnthropicLLM, LLMError, type LLM, type StructuredRequest, type StructuredResult } from './llm.js';

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

export interface DeepSeekOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

interface Delta { content?: string | null; reasoning_content?: string | null }
interface Chunk {
  model?: string;
  choices?: { delta?: Delta; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number } | null;
}

/** The model's text as JSON: tolerates a ```json fence or prose around one object. */
export function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { /* fall through */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new SyntaxError('no JSON object in the reply');
}

export function schemaPrompt(system: string, schema: z.ZodType): string {
  const json = JSON.stringify(z.toJSONSchema(schema, { unrepresentable: 'any' }));
  return `${system}\n\nAnswer with one JSON object and nothing else. It must validate against this JSON Schema:\n${json}`;
}

/** deepseek-chat caps output at 8K tokens; the reasoner allows far more. */
export const maxOutput = (model: string) => (model.includes('reasoner') ? 32_000 : 8_192);

/** The swarm's model, picked by llmProvider(): Anthropic or DeepSeek. */
export function createLLM(): LLM {
  return llmProvider() === 'deepseek' ? new DeepSeekLLM() : new AnthropicLLM();
}

export class DeepSeekLLM implements LLM {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetch: typeof fetch;

  constructor(o: DeepSeekOptions = {}) {
    this.apiKey = o.apiKey ?? process.env.DEEPSEEK_API_KEY ?? '';
    this.baseUrl = (o.baseUrl ?? process.env.DEEPSEEK_BASE_URL ?? DEEPSEEK_BASE_URL).replace(/\/+$/, '');
    this.fetch = o.fetch ?? fetch;
  }

  async structured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    if (!this.apiKey) throw new LLMError('DEEPSEEK_API_KEY is not set', 'api');
    const t0 = Date.now();
    const system = schemaPrompt(req.system, req.schema);
    let lastSchemaError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { text, model, usage, finish } = await this.stream(req, system);
      if (finish === 'length') throw new LLMError(`${req.model} hit max_tokens=${Math.min(req.maxTokens, maxOutput(req.model))}`, 'truncated');
      if (finish === 'content_filter') throw new LLMError(`${req.model} declined (content_filter)`, 'refusal');
      try {
        const value = req.schema.parse(extractJson(text));
        return { value, model, usage, ms: Date.now() - t0 };
      } catch (e) {
        lastSchemaError = e;
      }
    }
    throw new LLMError(`${req.model} returned output that does not match the schema: ${String(lastSchemaError)}`, 'schema');
  }

  private async stream<T>(req: StructuredRequest<T>, system: string) {
    const res = await this.fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: req.model,
        max_tokens: Math.min(req.maxTokens, maxOutput(req.model)),
        messages: [{ role: 'system', content: system }, { role: 'user', content: req.user }],
        response_format: { type: 'json_object' },
        stream: true,
        stream_options: { include_usage: true },
      }),
      ...(req.signal ? { signal: req.signal } : {}),
    });
    if (!res.ok || !res.body) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      throw new LLMError(`${req.model}: API ${res.status} ${detail}`.trim(), 'api');
    }
    let text = '', model = req.model, finish: string | null = null, buf = '';
    const usage = { input: 0, output: 0, cacheRead: 0 };
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    const handle = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      const c = JSON.parse(data) as Chunk;
      if (c.model) model = c.model;
      if (c.usage) {
        usage.input = c.usage.prompt_tokens ?? 0;
        usage.output = c.usage.completion_tokens ?? 0;
        usage.cacheRead = c.usage.prompt_cache_hit_tokens ?? 0;
      }
      for (const ch of c.choices ?? []) {
        const d = ch.delta ?? {};
        if (d.reasoning_content) req.onThinking?.(d.reasoning_content);
        if (d.content) { text += d.content; req.onText?.(d.content); }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, nl).trim()); buf = buf.slice(nl + 1); }
    }
    if (buf.trim()) handle(buf.trim());
    return { text, model, usage, finish: finish as string | null };
  }
}
