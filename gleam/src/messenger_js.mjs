export const compare = (left, right) =>
  String(left).localeCompare(String(right));
export const iso = (time) => new Date(Number(time)).toISOString();
