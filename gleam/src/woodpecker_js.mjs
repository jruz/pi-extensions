export const same = Object.is;
export const prefix = (text, size) => String(text).slice(0, Number(size));
export const length = (text) => String(text).length;
export const quote = (text) => String(text).replaceAll("'", "'\\''");
export const matches = (text, pattern) =>
  new RegExp(String(pattern), "i").test(String(text));
export const parameter = (value) =>
  new globalThis.URLSearchParams({ branch: String(value) }).toString();
export const key = (repo, kind, value) => JSON.stringify([repo, kind, value]);
export const exact = (text, pattern) =>
  new RegExp(String(pattern)).test(String(text));
export const ceil = Math.ceil;
