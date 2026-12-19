export const floor = Math.floor;
export const ceil = Math.ceil;
export const fixed = (number, precision) =>
  Number(number).toFixed(Number(precision));
export const ratio = (value, divisor) => value / divisor;
