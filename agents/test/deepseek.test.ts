import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DeepSeekLLM, extractJson, maxOutput } from '../src/deepseek.js';
import { llmProvider, modelConfig } from '../src/env.js';
import { LLMError } from '../src/llm.js';

const schema = z.object({ riskScore: z.number(), verdict: z.enum(['SAFE', 'DANGER']) });
const req = (extra = {}) => ({ schema, system: 'judge the token', user: 'mint X', model: 'deepseek-chat', effort: 'low' as const, maxTokens: 12_000, meta: { agent: 'judge', phase: 'judge' as const }, ...extra });

/** A fake DeepSeek: streams each reply as SSE chunks, one reply per call. */
function sse(...replies: string[]) {
  const bodies: unknown[] = [];
  const f = vi.fn(async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    const text = replies.shift() ?? '';
    const lines = [
      { model: 'deepseek-chat', choices: [{ delta: { reasoning_content: 'thinking…' } }] },
      ...[text.slice(0, 5), text.slice(5)].map(t => ({ choices: [{ delta: { content: t } }] })),
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 64 } },
    ].map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    return text === 'ERR' ? new Response('bad key', { status: 401 }) : new Response(lines, { status: 200 });
  });
  return { f: f as unknown as typeof fetch, bodies };
}

describe('DeepSeekLLM', () => {
  it('streams, validates against the schema and reports usage', async () => {
    const { f, bodies } = sse('{"riskScore": 80, "verdict": "DANGER"}');
    const thinking: string[] = [], text: string[] = [];
    const r = await new DeepSeekLLM({ apiKey: 'k', fetch: f }).structured(req({ onThinking: (d: string) => thinking.push(d), onText: (d: string) => text.push(d) }));
    expect(r.value).toEqual({ riskScore: 80, verdict: 'DANGER' });
    expect(r.usage).toEqual({ input: 100, output: 20, cacheRead: 64 });
    expect(thinking.join('')).toBe('thinking…');
    expect(text.join('')).toContain('DANGER');
    const body = bodies[0] as { max_tokens: number; response_format: unknown; messages: { content: string }[] };
    expect(body.max_tokens).toBe(8_192);                       // clamped to deepseek-chat's cap
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]!.content).toContain('JSON Schema');
  });

  it('retries once on a schema miss, then gives up', async () => {
    const ok = sse('{"riskScore": "high"}', '```json\n{"riskScore": 10, "verdict": "SAFE"}\n```');
    expect((await new DeepSeekLLM({ apiKey: 'k', fetch: ok.f }).structured(req())).value.verdict).toBe('SAFE');
    const bad = sse('{}', 'not json');
    await expect(new DeepSeekLLM({ apiKey: 'k', fetch: bad.f }).structured(req())).rejects.toMatchObject({ kind: 'schema' });
  });

  it('surfaces API errors and a missing key as LLMError', async () => {
    await expect(new DeepSeekLLM({ apiKey: 'k', fetch: sse('ERR').f }).structured(req())).rejects.toMatchObject({ kind: 'api' });
    await expect(new DeepSeekLLM({ apiKey: '', fetch: sse('{}').f }).structured(req())).rejects.toBeInstanceOf(LLMError);
  });

  it('reads JSON wrapped in prose or fences', () => {
    expect(extractJson('Here: {"a":1} done')).toEqual({ a: 1 });
    expect(maxOutput('deepseek-reasoner')).toBeGreaterThan(8_192);
  });
});

describe('provider switch', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });
  it('picks DeepSeek when asked, and ignores Claude model ids left in the env', () => {
    process.env.SENTINEL_LLM = 'deepseek';
    process.env.SENTINEL_JUDGE_MODEL = 'claude-opus-5-5';
    process.env.SENTINEL_SPECIALIST_MODEL = 'deepseek-reasoner';
    expect(llmProvider()).toBe('deepseek');
    expect(modelConfig()).toMatchObject({ judge: 'deepseek-chat', specialist: 'deepseek-reasoner' });
  });
  it('defaults to Anthropic while its key is set', () => {
    delete process.env.SENTINEL_LLM;
    process.env.ANTHROPIC_API_KEY = 'x';
    process.env.DEEPSEEK_API_KEY = 'y';
    delete process.env.SENTINEL_JUDGE_MODEL;
    expect(llmProvider()).toBe('anthropic');
    expect(modelConfig().judge).toBe('claude-opus-5-5');
  });
});
