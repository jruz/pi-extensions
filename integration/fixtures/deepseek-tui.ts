import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function deepSeekFixture(_pi: ExtensionAPI): void {
  process.env["DEEPSEEK_API_KEY"] = "fixture-key";
  const originalFetch = globalThis.fetch;
  const fixtureFetch: Omit<typeof fetch, "preconnect"> & {
    (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response>;
  } = (input, init) => {
    if (input === "https://api.deepseek.com/models") {
      const response = Response.json({ data: [{ id: "deepseek-flash" }] });
      return Promise.resolve(response);
    }
    if (input === "https://api.deepseek.com/user/balance") {
      const response = Response.json({
        balance_infos: [
          {
            currency: "USD",
            granted_balance: "0.00",
            topped_up_balance: "12.34",
            total_balance: "12.34",
          },
        ],
        is_available: true,
      });
      return Promise.resolve(response);
    }
    return originalFetch(input, init);
  };
  globalThis.fetch = Object.assign(fixtureFetch, {
    preconnect: originalFetch.preconnect,
  });
}
