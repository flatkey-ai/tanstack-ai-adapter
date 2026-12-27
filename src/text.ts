import type { ModelReasoning } from '@tanstack/ai'
import type { ModelReasoningCapability } from '@tanstack/ai/adapter-internals'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import type { OpenAICompatibleChatAdapter } from '@tanstack/ai-openai/compatible'

import { resolveConfig } from './client.js'
import type { FlatkeyConfig } from './client.js'
import { FLATKEY_TEXT_MODELS } from './models.js'
import type { FlatkeyTextModel } from './models.js'

export interface FlatkeyTextConfig extends FlatkeyConfig {
  /** `modelOptions` for every call. Those of the call win. */
  defaultModelOptions?: Record<string, unknown>
}

type Definition<TModel extends string> = Extract<
  (typeof FLATKEY_TEXT_MODELS)[number],
  { name: TModel }
>

/** A model this version doesn't know may get images as well as text. */
type Input<TModel extends string> = [Definition<TModel>] extends [never]
  ? readonly ['text', 'image']
  : Definition<TModel>['input']

/** The levels of `chat({ reasoning })`, or `never` for a model without them. */
type Reasoning<TLevels> =
  TLevels extends Exclude<ModelReasoning, false> ? ModelReasoningCapability<TLevels> : never

export type FlatkeyTextAdapter<TModel extends string> = OpenAICompatibleChatAdapter<
  TModel,
  Record<string, any>,
  Input<TModel>,
  readonly [],
  Reasoning<Definition<TModel>['reasoning']>
>

/**
 * A text model on Flatkey for `chat()`.
 *
 * @example
 * ```ts
 * const stream = chat({
 *   adapter: flatkeyText('deepseek-v4-1-flash-1214'),
 *   messages,
 *   threadId,
 * })
 * ```
 */
export function flatkeyText<TModel extends FlatkeyTextModel | (string & {})>(
  model: TModel,
  { defaultModelOptions, ...config }: FlatkeyTextConfig = {},
): FlatkeyTextAdapter<TModel> {
  const { apiKey, baseURL, headers, fetch } = resolveConfig(config)
  return openaiCompatibleText(model, {
    name: 'flatkey',
    apiKey,
    baseURL: `${baseURL}/v1`,
    defaultHeaders: headers,
    fetch,
    defaultModelOptions,
    reasoning: FLATKEY_TEXT_MODELS.find(({ name }) => name === model)?.reasoning,
    // A model that thinks before it calls a tool needs its thinking back with the result.
    replayReasoningAs: 'reasoning_content',
  }) as FlatkeyTextAdapter<TModel>
}
