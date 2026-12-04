import { z } from "zod";

/** A publication attributed to an original that contributes to an advisory row. */
export interface AdvisoryPublication {
  advisoryId: string;
  originalId: string;
  sourcePublisher: string;
  url: string;
}

export const advisoryPublicationsSchema: z.ZodType<
  AdvisoryPublication[] | undefined
> = z
  .array(
    z.object({
      advisoryId: z.string(),
      originalId: z.string(),
      sourcePublisher: z.string(),
      url: z.string(),
    }),
  )
  .optional();

export const ADVISORY_PUBLICATIONS_FIELDS =
  "advisoryPublications { advisoryId originalId sourcePublisher url }";
