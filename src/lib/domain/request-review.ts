import { z } from "zod";

export interface RequestReviewHold {
  since: string;
  note: string;
}

export const requestReviewInputSchema = z.strictObject({
  action: z.enum(["review_later", "restore_review"]),
  version: z.int().positive(),
  note: z.string().trim().max(2000).default(""),
});
export type RequestReviewInput = z.infer<typeof requestReviewInputSchema>;
