import { t } from '../../locales/plugins';
import type { Context } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gatewayRequestModel } from '../../../shared/subagent/model';
import {
  modelCompatibilityText,
  subagentModelName,
  type DshHostEvent,
  type DshServiceConfig,
  type DshModelCompatibility,
} from '../../../shared/plugins/dsh';

/** Generic model services use the host-selected configuration, including the existing subagent model. */
export async function installModelServices(
  ctx: Context,
  config: DshServiceConfig,
  home: string,
  compatibility?: () => DshModelCompatibility | undefined,
) {
  const provided = new Set(
    ['attachments', 'agentDefaultModel', 'credentials', 'llm', 'speechToText'].filter(
      (name) => !ctx.get(name),
    ),
  );
  const imageDirectory = path.join(home, 'attachments');
  await mkdir(imageDirectory, { recursive: true, mode: 0o700 });
  const imageHostPath = (ref: { attachmentId: string }) => {
    if (!/^sha256:[a-f0-9]{64}$/.test(ref.attachmentId))
      throw new Error(t('invalidImageReference'));
    return path.join(imageDirectory, ref.attachmentId.slice(7));
  };
  if (provided.has('attachments'))
    ctx.provide('attachments', {
      imageLimits: { maxImageBytes: 10 * 1024 * 1024 },
      imageHostPath,
      async saveImages(images: { data: Uint8Array; mediaType: string }[]) {
        return Promise.all(
          images.map(async (image) => {
            if (
              !(image.data instanceof Uint8Array) ||
              image.data.length > 10 * 1024 * 1024 ||
              !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.mediaType)
            )
              throw new Error(t('invalidImage'));
            const ref = {
              attachmentId: `sha256:${createHash('sha256').update(image.data).digest('hex')}`,
              mediaType: image.mediaType,
              bytes: image.data.length,
            };
            await writeFile(imageHostPath(ref), image.data, { mode: 0o600 });
            return ref;
          }),
        );
      },
    });
  const configured = () => !!(config.baseUrl && (config.model || config.heartEnv));
  const selection = () => {
    const status = compatibility?.();
    if (status && !status.supported) {
      process.send?.({ type: 'model-unavailable' } satisfies DshHostEvent);
      throw new Error(modelCompatibilityText(status));
    }
    if (!configured()) throw new Error(t('noModel'));
    return { provider: config.provider, model: config.model };
  };
  if (provided.has('agentDefaultModel'))
    ctx.provide('agentDefaultModel', { currentSelection: selection });
  if (provided.has('credentials'))
    ctx.provide('credentials', {
      resolve(ref: string) {
        selection();
        if (ref !== 'OPENAI_API_KEY' || !config.apiKey)
          throw new Error(t('credentialsMissing', { ref }));
        return { value: config.apiKey };
      },
    });
  if (provided.has('llm'))
    ctx.provide('llm', {
      listProviders: () =>
        compatibility?.()?.supported !== false && configured()
          ? [{ id: config.provider, name: t('hostModel') }]
          : [],
      listModels: (provider: string) =>
        compatibility?.()?.supported !== false && configured() && provider === config.provider
          ? [{ id: config.model, name: subagentModelName(config.model) }]
          : [],
      resolveModelInfo: () => ({ reasoning: { efforts: [] } }),
      async *stream(options: {
        provider: string;
        model: string;
        messages: {
          role: string;
          content: (
            | { type: 'text'; text: string }
            | { type: 'image'; attachment: { attachmentId: string; mediaType: string } }
          )[];
        }[];
        system?: string;
        temperature?: number;
        signal?: AbortSignal;
        tools?: unknown[];
      }) {
        selection();
        const current = { ...config };
        if (options.provider !== current.provider || options.model !== current.model)
          throw new Error(t('providerMissing'));
        if (options.tools?.length) throw new Error(t('toolsUnsupported'));
        const messages: unknown[] = options.system
          ? [{ role: 'system', content: options.system }]
          : [];
        for (const message of options.messages) {
          const content = [];
          for (const block of message.content) {
            const { type } = block;
            if (type === 'text') content.push({ type: 'text', text: block.text });
            else if (type === 'image') {
              const data = await readFile(
                (
                  ctx.get('attachments') as { imageHostPath(ref: { attachmentId: string }): string }
                ).imageHostPath(block.attachment),
              );
              content.push({
                type: 'image_url',
                image_url: {
                  url: `data:${block.attachment.mediaType};base64,${data.toString('base64')}`,
                },
              });
            } else throw new Error(t('unsupportedBlock', { type }));
          }
          messages.push({
            role: message.role,
            content:
              message.role === 'assistant'
                ? content.map((part) => ('text' in part ? part.text : '')).join('')
                : content,
          });
        }
        const response = await fetch(current.baseUrl + '/chat/completions', {
          method: 'POST',
          redirect: 'error',
          headers: {
            ...(current.apiKey ? { authorization: `Bearer ${current.apiKey}` } : {}),
            ...(current.heartEnv && { 'X-Env': current.heartEnv }),
            'content-type': 'application/json',
          },
          signal: options.signal,
          body: JSON.stringify({
            model: current.heartEnv
              ? gatewayRequestModel(options.model, current.heartEnv)
              : options.model,
            messages,
            stream: true,
            ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
          }),
        });
        if (!response.ok) {
          const message =
            response.status === 401
              ? t('apiUnauthorized')
              : t('apiError', { status: response.status });
          process.send?.({ type: 'model-error', message } satisfies DshHostEvent);
          throw new Error(message);
        }
        if (!response.body) throw new Error(t('streamMissing'));
        const reader = response.body.getReader(),
          decoder = new TextDecoder();
        let buffer = '';
        try {
          for (;;) {
            const chunk = await reader.read();
            buffer += decoder.decode(chunk.value, { stream: !chunk.done });
            const lines = buffer.split('\n');
            buffer = chunk.done ? '' : lines.pop()!;
            for (const raw of lines) {
              const line = raw.trim();
              if (!line.startsWith('data:')) continue;
              const data = line.slice(5).trim();
              if (data === '[DONE]') return;
              const event = JSON.parse(data);
              if (event.error) throw new Error(t('generationFailed'));
              const delta = event.choices?.[0]?.delta;
              if (delta?.tool_calls?.length) throw new Error(t('toolsUnsupported'));
              if (typeof delta?.content === 'string')
                yield { type: 'text-delta', index: 0, text: delta.content };
              if (typeof delta?.reasoning_content === 'string')
                yield { type: 'reasoning-delta', index: 1, text: delta.reasoning_content };
            }
            if (chunk.done) break;
          }
        } finally {
          await reader.cancel();
        }
      },
    });
  if (provided.has('speechToText'))
    ctx.provide('speechToText', {
      listProviders: () => [],
      resolve(input: { audio: Uint8Array; language?: string }) {
        if (
          !(input.audio instanceof Uint8Array) ||
          !input.audio.length ||
          input.audio.length > 25 * 1024 * 1024 ||
          (input.language !== undefined && typeof input.language !== 'string')
        )
          throw new Error(t('invalidVoice'));
        return input;
      },
      async transcribe() {
        throw new Error(t('transcriptionUnavailable'));
      },
    });
  return provided;
}
