import type { ModelAuth } from "@earendil-works/pi-ai";
import {
  readStoredCredential,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { z } from "zod";

const oauthCredentialSchema = z
  .looseObject({
    access: z.string().min(1),
    expires: z.number(),
    refresh: z.string(),
    type: z.literal("oauth"),
  })
  .readonly();
const apiKeyCredentialSchema = z.object({ type: z.literal("api_key") });

export type UsageOAuthAuth =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "oauth"; auth: ModelAuth }>;

export const resolveUsageOAuth = async (
  registry: ExtensionContext["modelRegistry"],
  providerId: string,
): Promise<UsageOAuthAuth> => {
  const status = registry.getProviderAuthStatus(providerId);
  if (status.configured && status.source === "runtime") return { kind: "none" };
  const credential: unknown = readStoredCredential(providerId);
  if (
    credential === undefined ||
    apiKeyCredentialSchema.safeParse(credential).success
  )
    return { kind: "none" };
  const oauth = registry.getProvider(providerId)?.auth.oauth;
  const parsed = oauthCredentialSchema.safeParse(credential);
  if (
    oauth === undefined ||
    !parsed.success ||
    parsed.data.expires <= Date.now()
  )
    return { kind: "unavailable" };
  const auth = await oauth.toAuth(parsed.data);
  return { auth, kind: "oauth" };
};

export const usageAuthHeaders = (
  auth: ModelAuth,
  defaults?: Readonly<Record<string, string>>,
): Headers => {
  const headers = new Headers(defaults);
  if (auth.apiKey !== undefined)
    headers.set("Authorization", `Bearer ${auth.apiKey}`);
  if (auth.headers !== undefined) {
    Object.entries(auth.headers).forEach(([name, value]) => {
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    });
  }
  return headers;
};
