import type { OAuthCredential } from "@earendil-works/pi-ai";

export const requestUrl = (input: Parameters<typeof fetch>[0]): string => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
};

export const backendModel = {
  context_window: 272000,
  display_name: "GPT-6.3 Astra",
  input_modalities: ["text", "image", "audio"],
  max_context_window: 872000,
  slug: "gpt-6.3-astra",
  supported_in_api: true,
  supported_reasoning_levels: [
    { effort: "low" },
    { effort: "medium" },
    { effort: "high" },
    { effort: "xhigh" },
    { effort: "max" },
    { effort: "ultra" },
    { effort: "persistent" },
  ],
  visibility: "list",
};

export const releaseResponse = () =>
  Response.json({ tag_name: "rust-v0.177.1" });
export const catalogResponse = () => Response.json({ models: [backendModel] });
export const credential = (accountId: string): OAuthCredential => ({
  access: `synthetic-access-${accountId}`,
  accountId,
  expires: Date.now() + 3_600_000,
  refresh: `synthetic-refresh-${accountId}`,
  type: "oauth",
});
