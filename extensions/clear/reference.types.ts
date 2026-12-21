export type ReferenceOption = Readonly<{
  id: string;
  label: string;
  modified: number;
}>;

export type ReferenceSession = Readonly<{
  id: string;
  name?: string;
  firstMessage: string;
  modified: Date;
}>;
