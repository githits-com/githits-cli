import { z } from "zod";

/**
 * Where a shipped native member came from, as the backend established it for
 * the exact `memberPaths`. `VERIFIED_BUILD` means the compiled member matches
 * a build in an authenticated distribution archive; `DECLARED_SBOM` is the
 * publisher's SBOM declaration, with the release as written there. An origin
 * never carries a verdict: the backend's assessment decides applicability,
 * and the client never compares releases.
 */
export interface DistributionOrigin {
  /** `VERIFIED_BUILD`, `DECLARED_SBOM`, or a later backend value. */
  evidenceKind: string;
  /** Selected only by detailed views. */
  packageType?: string;
  distribution: string;
  packageName: string;
  /** Verbatim: an RPM verified build includes the epoch, a declaration may not. */
  release: string;
  stream?: string | null;
  architecture?: string | null;
  /** Selected only by detailed views, which list each origin's files. */
  memberPaths?: string[];
  sourcePackage?: string | null;
  purl?: string | null;
  declarationPath?: string | null;
  originalPath?: string | null;
}

const COMPACT_FIELDS =
  "evidenceKind distribution packageName release stream architecture";

/** Compact text names each origin's subject, without its files. */
export const DISTRIBUTION_ORIGINS_TEXT: string = `distributionOrigins { ${COMPACT_FIELDS} }`;
/** Verbose text and JSON keep every origin field, files included. */
export const DISTRIBUTION_ORIGINS_DETAIL: string = `distributionOrigins { ${COMPACT_FIELDS} memberPaths packageType sourcePackage purl declarationPath originalPath }`;

const optionalText = z.string().nullish();
const originSchema = z.object({
  evidenceKind: z.string(),
  packageType: z.string().optional(),
  distribution: z.string(),
  packageName: z.string(),
  release: z.string(),
  stream: optionalText,
  architecture: optionalText,
  memberPaths: z.array(z.string()).optional(),
  sourcePackage: optionalText,
  purl: optionalText,
  declarationPath: optionalText,
  originalPath: optionalText,
}) satisfies z.ZodType<DistributionOrigin>;

/**
 * The backend returns an empty list when nothing is established; an empty
 * list carries no evidence, so projections omit it.
 */
export const distributionOriginsSchema: z.ZodType<
  DistributionOrigin[] | undefined
> = z
  .array(originSchema)
  .optional()
  .transform((origins) => (origins?.length ? origins : undefined));
