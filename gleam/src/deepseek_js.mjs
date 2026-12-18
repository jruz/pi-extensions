export const utc = (timestamp) => {
  const date = new Date(Number(timestamp));
  return [date.getUTCDay(), date.getUTCHours()];
};
export const identical = (a, b) => a === b;
export const title = (id, prefix, brand) =>
  String(id)
    .replace(new RegExp("^" + String(prefix), "i"), String(brand))
    .replaceAll("-", " ")
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
