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

export const corpusChecksSchema = z
  .array(
    z.object({
      corpus: z.string(),
      state: z.string(),
      acquisitionStatus: z.string().nullable(),
      lastSuccessAt: z.string().nullable(),
      lastFullSuccessAt: z.string().nullable(),
    }),
  )
  .optional();

export type CorpusCheck = NonNullable<
  z.infer<typeof corpusChecksSchema>
>[number];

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
  for (const fields of [CORPUS_FIELDS, PROJECT_FIELDS]) {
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
