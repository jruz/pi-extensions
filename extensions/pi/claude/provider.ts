import { anthropicMessagesApi } from "@earendil-works/pi-ai/compat";
import type {
  ExtensionAPI,
  ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import {
  billingPayload,
  claudeApi,
  claudeRequest,
} from "../../claude/request.ts";

export default function claude(
  pi: Pick<ExtensionAPI, "registerProvider">,
): void {
  const delegate = anthropicMessagesApi();
  const streamSimple: NonNullable<ProviderConfig["streamSimple"]> = (
    model,
    context,
    options,
  ) => {
    const { api, cacheRetention, needsBillingBlock } = claudeRequest(
      model.api,
      options?.apiKey,
      options?.cacheRetention,
    );
    const anthropicModel = { ...model, api };
    const cachedOptions = { ...options, cacheRetention };
    if (!needsBillingBlock)
      return delegate.streamSimple(anthropicModel, context, cachedOptions);

    return delegate.streamSimple(anthropicModel, context, {
      ...cachedOptions,
      onPayload: async (payload, payloadModel) => {
        const replacement = await options?.onPayload?.(payload, payloadModel);
        return billingPayload(payload, replacement);
      },
    });
  };
  pi.registerProvider("anthropic", { api: claudeApi, streamSimple });
}
