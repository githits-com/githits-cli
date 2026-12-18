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
export const VERSION_COMMIT_DISAGREEMENT_FIELD = "versionCommitDisagreementIds";
export const versionCommitDisagreementIdsSchema: z.ZodType<
  string[] | undefined
> = z.array(z.string()).optional();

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
  const selections = [
    CORPUS_FIELDS,
    COMPACT_CORPUS_FIELDS,
    PROJECT_FIELDS,
    VERSION_COMMIT_DISAGREEMENT_FIELD,
  ];
  let query = request.query;
  for (const { message } of result.data.errors) {
    const selection = selections.find(
      (fields) =>
        request.query.includes(fields) &&
        message.startsWith(
          `Cannot query field "${fields.split(" ")[0]}" on type "`,
        ),
    );
    if (!selection) return response;
    query = query.replaceAll(selection, "");
  }
  return postPkgseerGraphql({ ...request, query });
}
