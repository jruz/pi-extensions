export const ceil = Math.ceil;
export const round = Math.round;
export const number = Number;
export const repeat = (text, count) => String(text).repeat(Number(count));
export const fixed = (value, digits) => Number(value).toFixed(Number(digits));
export const trimZeros = (text) => String(text).replace(/\.?0+$/, "");
export const count = (text, pattern) =>
  Array.from(String(text).matchAll(new RegExp(String(pattern), "gm"))).length;
export const partition = (text, separator) => {
  const value = String(text);
  const delimiter = String(separator);
  const index = value.indexOf(delimiter);
  return index < 0
    ? [value, false, ""]
    : [value.slice(0, index), true, value.slice(index + delimiter.length)];
};
export const tail = (text, separator) => {
  const value = String(text);
  return value.slice(value.lastIndexOf(String(separator)));
};
export const includes = (text, part) => String(text).includes(String(part));
