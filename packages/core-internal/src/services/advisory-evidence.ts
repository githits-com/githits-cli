import { z } from "zod";
import {
  type PkgseerGraphqlRequest,
  type PkgseerGraphqlResponse,
  postPkgseerGraphql,
} from "../shared/pkgseer-graphql.js";

export const CORPUS_FIELDS =
  "corpusChecks { corpus state acquisitionStatus lastSuccessAt lastFullSuccessAt }";
export const PROJECT_FIELDS =
  "githubProjectRecords { osvId sourceUrl summary withdrawnAt affected { package { ecosystem name } vulnerableVersionRange patchedVersions } }";

export const COMPACT_CORPUS_FIELDS =
  "corpusChecks { corpus state acquisitionStatus }";
export const OVERVIEW_CORPUS_FIELDS =
  "corpusChecks { corpus state acquisitionStatus lastSuccessAt @include(if: $includeVerboseFields) lastFullSuccessAt @include(if: $includeVerboseFields) }";

export interface CorpusCheck {
  corpus: string;
  state: string;
  acquisitionStatus: string | null;
  lastSuccessAt?: string | null;
  lastFullSuccessAt?: string | null;
}

export const corpusChecksSchema: z.ZodType<CorpusCheck[] | undefined> = z
  .array(
    z.object({
      corpus: z.string(),
      state: z.string(),
      acquisitionStatus: z.string().nullable(),
      lastSuccessAt: z.string().nullish(),
      lastFullSuccessAt: z.string().nullish(),
    }),
  )
  .optional();

const validationFailure = z.object({
  data: z.null().optional(),
  errors: z
    .array(z.object({ message: z.string(), path: z.never().optional() }))
    .nonempty(),
});

/** Older PkgSeer schemas reject the operation before execution. Never replay a
 * resolver failure, a partial response, or an unrelated validation error. */
export async function postAdvisoryQuery(
  request: PkgseerGraphqlRequest,
): Promise<PkgseerGraphqlResponse> {
  const response = await postPkgseerGraphql(request);
  if (response.status !== 200 && response.status !== 400) return response;
  const result = validationFailure.safeParse(response.parsedBody);
  if (!result.success) return response;
  for (const fields of [
    CORPUS_FIELDS,
    COMPACT_CORPUS_FIELDS,
    OVERVIEW_CORPUS_FIELDS,
    PROJECT_FIELDS,
  ]) {
    const field = fields.split(" ")[0];
    if (
      request.query.includes(fields) &&
      result.data.errors.every(({ message }) =>
        message.startsWith(`Cannot query field "${field}" on type "`),
      )
    ) {
      return postPkgseerGraphql({
        ...request,
        query: request.query.replaceAll(fields, ""),
      });
    }
  }
  return response;
}
