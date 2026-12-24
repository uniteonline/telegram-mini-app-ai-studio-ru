import { MODEL_COSTS } from './quota.mjs';

export const MODEL_CATALOG = Object.freeze([
  {
    id: 'deepseek-v4-1-flash',
    label: 'DeepSeek V4.1 Flash',
    capability: 'chat',
    protocol: 'openai',
    cost: MODEL_COSTS['deepseek-v4-1-flash'],
    description: 'Быстрые и экономичные ответы на русском',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    capability: 'chat',
    protocol: 'openai',
    cost: MODEL_COSTS['gemini-4-hydrogen'],
    description: 'Лёгкая модель для текстов и саммари',
  },
  {
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    capability: 'chat',
    protocol: 'openai',
    cost: MODEL_COSTS['gpt-6.2-sol'],
    description: 'Универсальная модель для работы и кода',
  },
  {
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    capability: 'chat',
    protocol: 'anthropic',
    cost: MODEL_COSTS['claude-sonnet-5-6'],
    description: 'Сильный стиль текста, код и аналитика',
  },
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    capability: 'chat',
    protocol: 'anthropic',
    cost: MODEL_COSTS['claude-opus-5-6'],
    description: 'Флагманский анализ и сложные задачи',
  },
  {
    id: 'Doubao-Seedream-5.0-pro',
    label: 'Seedream 5.0 Pro',
    capability: 'image',
    protocol: 'images',
    cost: MODEL_COSTS['Doubao-Seedream-5.0-pro'],
    description: 'Фотореалистичная генерация изображений и типографика',
  },
  {
    id: 'Doubao-Seedance-2.5',
    label: 'Seedance 2.5',
    capability: 'video',
    protocol: 'video_async',
    cost: MODEL_COSTS['Doubao-Seedance-2.5'],
    description: 'Асинхронная генерация AI-видео (text/image-to-video)',
  },
]);

const CATALOG_BY_ID = new Map(MODEL_CATALOG.map(item => [item.id, item]));

export function getModelSpec(modelId) {
  return CATALOG_BY_ID.get(modelId) || null;
}

/**
 * Unified Modelseed API client covering:
 * - OpenAI-compatible `/v1/chat/completions` (DeepSeek, GPT, Gemini)
 * - Anthropic `/v1/messages` (Claude Sonnet 5.6 / Opus 5.6 with Prompt Caching)
 * - Image generation `/v1/images/generations` (Doubao-Seedream-5.0-pro)
 * - Async video tasks `/v1/videos/generations` (Doubao-Seedance-2.5)
 */
export function createModelseedClient({
  apiKey,
  origin = 'https://ruapi.modelseed.dev',
  fetchImpl = globalThis.fetch,
}) {
  const base = String(origin).replace(/\/+$/, '');

  async function requestJson(path, { method = 'POST', headers = {}, body } = {}) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      const detail = parsed?.error?.message || parsed?.message || text.slice(0, 200);
      throw new Error(`Modelseed ${path} failed (${res.status}): ${detail}`);
    }
    return parsed;
  }

  return {
    async chat({
      model = 'deepseek-v4-1-flash',
      messages,
      system = 'Ты — полезный AI-ассистент в Telegram Mini App. Отвечай чётко, структурированно и по делу на языке пользователя.',
      maxTokens = 1024,
    }) {
      const spec = getModelSpec(model);
      if (!spec || spec.capability !== 'chat') {
        throw new Error(`Unsupported chat model: ${model}`);
      }
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error('messages must be a non-empty array');
      }

      if (spec.protocol === 'anthropic') {
        const data = await requestJson('/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: {
            model,
            max_tokens: maxTokens,
            system: [
              {
                type: 'text',
                text: system,
                cache_control: { type: 'ephemeral' },
              },
            ],
            messages: messages.map(m => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: String(m.content || ''),
            })),
          },
        });

        const text = Array.isArray(data.content)
          ? data.content
              .filter(b => b.type === 'text')
              .map(b => b.text)
              .join('\n')
              .trim()
          : '';

        return {
          model,
          protocol: 'anthropic',
          text,
          usage: data.usage || null,
        };
      }

      const data = await requestJson('/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: {
          model,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            ...messages.map(m => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: String(m.content || ''),
            })),
          ],
        },
      });

      return {
        model,
        protocol: 'openai',
        text: String(data?.choices?.[0]?.message?.content || '').trim(),
        usage: data.usage || null,
      };
    },

    async generateImage({
      prompt,
      size = '1024x1024',
      model = 'Doubao-Seedream-5.0-pro',
    }) {
      if (!prompt || !String(prompt).trim()) {
        throw new Error('Image prompt is required');
      }
      const data = await requestJson('/v1/images/generations', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: {
          model,
          prompt: String(prompt).trim(),
          size,
          n: 1,
        },
      });

      const first = data?.data?.[0] || {};
      return {
        model,
        url: first.url || null,
        b64Json: first.b64_json || null,
        revisedPrompt: first.revised_prompt || null,
      };
    },

    async createVideoTask({
      prompt,
      duration = 5,
      aspectRatio = '16:9',
      imageUrl = null,
      model = 'Doubao-Seedance-2.5',
    }) {
      if (!prompt || !String(prompt).trim()) {
        throw new Error('Video prompt is required');
      }
      const payload = {
        model,
        prompt: String(prompt).trim(),
        duration: Number(duration) || 5,
        aspect_ratio: aspectRatio,
      };
      if (imageUrl) {
        payload.image_url = imageUrl;
      }

      const data = await requestJson('/v1/videos/generations', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: payload,
      });

      return {
        model,
        taskId: data.id || data.task_id || '',
        status: data.status || 'queued',
      };
    },

    async getVideoTask({ taskId }) {
      if (!taskId) throw new Error('taskId is required');
      const data = await requestJson(`/v1/videos/generations/${encodeURIComponent(taskId)}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${apiKey}`,
        },
      });

      return {
        taskId: data.id || data.task_id || taskId,
        status: data.status || 'processing',
        progress: Number(data.progress ?? (data.status === 'succeeded' ? 100 : 0)),
        videoUrl: data.video_url || data.output?.video_url || data.data?.[0]?.url || null,
        error: data.error || null,
      };
    },
  };
}
