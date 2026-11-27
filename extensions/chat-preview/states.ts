import { z } from "zod";

export const statePreviewSchema = z.enum(["running", "pending"]);
