import { z } from "zod";

const noticeIdentitySchema = z
  .object({ revision: z.string().min(1), source: z.string().min(1) })
  .readonly();
const noticeSchema = noticeIdentitySchema
  .unwrap()
  .extend({ content: z.string(), customType: z.string(), details: z.unknown() })
  .readonly();
export const noticeBatchSchema = z
  .object({ notices: z.array(noticeSchema).readonly() })
  .readonly();
export type NoticeIdentity = z.infer<typeof noticeIdentitySchema>;
export type Notice = z.infer<typeof noticeSchema>;
