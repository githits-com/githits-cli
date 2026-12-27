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

const RELEASE_COUNTS = (score: string): string =>
  `affectedSeveritySummary { ${score}critical high medium low unscored } affectedMalwareCount undecidedBundledAdvisoryCount`;
/** The release's counts in a package overview, as the vulnerability report states them. */
export const RELEASE_COUNT_FIELDS: string = RELEASE_COUNTS("highestScore ");
/** Text prints no highest score. */
export const RELEASE_COUNT_TEXT_FIELDS: string = RELEASE_COUNTS("");

/** Selections an older backend can lack; each is left out as a whole. */
const OPTIONAL_SELECTIONS = [
  CORPUS_FIELDS,
  COMPACT_CORPUS_FIELDS,
  PROJECT_FIELDS,
  RELEASE_COUNT_FIELDS,
  RELEASE_COUNT_TEXT_FIELDS,
].map((selection) => ({
  selection,
  // Only the outer fields: the schema rejects an unknown field, not what is in it.
  fields: selection.replace(/\{.*\}/, "").match(/\w+/g) ?? [],
}));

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
  for (const { selection, fields } of OPTIONAL_SELECTIONS) {
    if (
      request.query.includes(selection) &&
      result.data.errors.every(({ message }) =>
        fields.some((field) =>
          message.startsWith(`Cannot query field "${field}" on type "`),
        ),
      )
    ) {
      return postPkgseerGraphql({
        ...request,
        query: request.query.replaceAll(selection, ""),
      });
    }
  }
  return response;
}
