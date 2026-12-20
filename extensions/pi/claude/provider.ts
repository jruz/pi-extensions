import { anthropicMessagesApi } from "@earendil-works/pi-ai/compat";
import type {
  ExtensionAPI,
  ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import {
  withBillingBlock,
  claudeCacheRetention,
} from "../../claude/payload.ts";

export default function claude(
  pi: Pick<ExtensionAPI, "registerProvider">,
): void {
  const delegate = anthropicMessagesApi();
  const streamSimple: NonNullable<ProviderConfig["streamSimple"]> = (
    model,
    context,
    options,
  ) => {
    if (model.api !== "anthropic-messages")
      throw new Error(`unexpected Claude API: ${model.api}`);
    const anthropicModel = { ...model, api: model.api };
    const cachedOptions = {
      ...options,
      cacheRetention: claudeCacheRetention(options?.cacheRetention),
    };
    if (!options?.apiKey?.startsWith("sk-ant-oat"))
      return delegate.streamSimple(anthropicModel, context, cachedOptions);

    return delegate.streamSimple(anthropicModel, context, {
      ...cachedOptions,
      onPayload: async (payload, payloadModel) => {
        const replacement = await options.onPayload?.(payload, payloadModel);
        return withBillingBlock(
          replacement === undefined ? payload : replacement,
        );
      },
    });
  };
  pi.registerProvider("anthropic", { api: "anthropic-messages", streamSimple });
}
