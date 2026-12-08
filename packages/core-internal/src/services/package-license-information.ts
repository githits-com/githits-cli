/**
 * Selected-release licensing wire contract. The backend owns interpretation;
 * this module validates and retains its answer, originals and inspection facts.
 */
import { z } from "zod";
import { READ_TARGET_SELECTION } from "./read-target.js";

// Exact annotations keep schema-output aliases usable in isolated declarations.
// Shapes remain the single field tree; no separate public DTO model is maintained.
// Self-type shape members expose exact leaf types to the isolated emitter, which
// otherwise erases reference-valued members. They never widen to any or unknown.
const stringSchema: z.ZodString = z.string();
const nullableStringSchema: z.ZodNullable<typeof stringSchema> =
  stringSchema.nullable();
const integerSchema: z.ZodNumber = z.number().int();
const nullableIntegerSchema: z.ZodNullable<typeof integerSchema> =
  integerSchema.nullable();
const booleanSchema: z.ZodBoolean = z.boolean();
const jsonSchema: ReturnType<typeof z.json> = z.json();
const stringsSchema: z.ZodArray<typeof stringSchema> = z.array(stringSchema);
const nullableStringsSchema: z.ZodNullable<typeof stringsSchema> =
  stringsSchema.nullable();

// Unlike the shared action decoder, evidence keeps every nullable locator leaf.
const licenseReadTargetShape = {
  target: stringSchema as typeof stringSchema,
  path: nullableStringSchema as typeof nullableStringSchema,
  selector: nullableStringSchema as typeof nullableStringSchema,
  startLine: nullableIntegerSchema as typeof nullableIntegerSchema,
  endLine: nullableIntegerSchema as typeof nullableIntegerSchema,
};
const licenseReadTargetSchema: z.ZodObject<typeof licenseReadTargetShape> =
  z.object(licenseReadTargetShape);
const licenseReadTargetNullableSchema: z.ZodNullable<
  typeof licenseReadTargetSchema
> = licenseReadTargetSchema.nullable();
export type LicenseReadTarget = z.output<typeof licenseReadTargetSchema>;

const licenseFileReferenceShape = {
  role: stringSchema as typeof stringSchema,
  field: stringSchema as typeof stringSchema,
  readStatus: stringSchema as typeof stringSchema,
  value: nullableStringSchema as typeof nullableStringSchema,
  valueOmissionReason: nullableStringSchema as typeof nullableStringSchema,
};
const licenseFileReferenceSchema: z.ZodObject<
  typeof licenseFileReferenceShape
> = z.object(licenseFileReferenceShape);
const licenseFileReferenceArraySchema: z.ZodArray<
  typeof licenseFileReferenceSchema
> = z.array(licenseFileReferenceSchema);
export type LicenseFileReference = z.output<typeof licenseFileReferenceSchema>;

const licenseFileReferenceCaptureShape = {
  source: stringSchema as typeof stringSchema,
  scope: stringSchema as typeof stringSchema,
  captureStatus: stringSchema as typeof stringSchema,
  coverage: stringSchema as typeof stringSchema,
  version: nullableStringSchema as typeof nullableStringSchema,
  manifestPath: nullableStringSchema as typeof nullableStringSchema,
  metadataUrl: nullableStringSchema as typeof nullableStringSchema,
  references:
    licenseFileReferenceArraySchema as typeof licenseFileReferenceArraySchema,
};
const licenseFileReferenceCaptureSchema: z.ZodObject<
  typeof licenseFileReferenceCaptureShape
> = z.object(licenseFileReferenceCaptureShape);
const licenseFileReferenceCaptureNullableSchema: z.ZodNullable<
  typeof licenseFileReferenceCaptureSchema
> = licenseFileReferenceCaptureSchema.nullable();
export type LicenseFileReferenceCapture = z.output<
  typeof licenseFileReferenceCaptureSchema
>;

const npmLicenseReferenceShape = {
  pointer: stringSchema as typeof stringSchema,
  url: nullableStringSchema as typeof nullableStringSchema,
  omissionReason: nullableStringSchema as typeof nullableStringSchema,
  readStatus: stringSchema as typeof stringSchema,
};
const npmLicenseReferenceSchema: z.ZodObject<typeof npmLicenseReferenceShape> =
  z.object(npmLicenseReferenceShape);
const npmLicenseReferenceArraySchema: z.ZodArray<
  typeof npmLicenseReferenceSchema
> = z.array(npmLicenseReferenceSchema);
export type NpmLicenseReference = z.output<typeof npmLicenseReferenceSchema>;

const npmLicenseCaptureShape = {
  source: stringSchema as typeof stringSchema,
  scope: stringSchema as typeof stringSchema,
  captureStatus: stringSchema as typeof stringSchema,
  manifestPath: stringSchema as typeof stringSchema,
  original: jsonSchema as typeof jsonSchema,
  references:
    npmLicenseReferenceArraySchema as typeof npmLicenseReferenceArraySchema,
};
const npmLicenseCaptureSchema: z.ZodObject<typeof npmLicenseCaptureShape> =
  z.object(npmLicenseCaptureShape);
const npmLicenseCaptureNullableSchema: z.ZodNullable<
  typeof npmLicenseCaptureSchema
> = npmLicenseCaptureSchema.nullable();
export type NpmLicenseCapture = z.output<typeof npmLicenseCaptureSchema>;

const mavenLicenseValuesShape = {
  name: nullableStringSchema as typeof nullableStringSchema,
  url: nullableStringSchema as typeof nullableStringSchema,
  distribution: nullableStringSchema as typeof nullableStringSchema,
  comments: nullableStringSchema as typeof nullableStringSchema,
};
const mavenLicenseValuesSchema: z.ZodObject<typeof mavenLicenseValuesShape> =
  z.object(mavenLicenseValuesShape);
export type MavenLicenseValues = z.output<typeof mavenLicenseValuesSchema>;

const mavenLicenseDeclaringPomShape = {
  groupId: stringSchema as typeof stringSchema,
  artifactId: stringSchema as typeof stringSchema,
  version: stringSchema as typeof stringSchema,
  repositoryId: stringSchema as typeof stringSchema,
  section: stringSchema as typeof stringSchema,
  index: integerSchema as typeof integerSchema,
};
const mavenLicenseDeclaringPomSchema: z.ZodObject<
  typeof mavenLicenseDeclaringPomShape
> = z.object(mavenLicenseDeclaringPomShape);
const mavenLicenseDeclaringPomNullableSchema: z.ZodNullable<
  typeof mavenLicenseDeclaringPomSchema
> = mavenLicenseDeclaringPomSchema.nullable();
export type MavenLicenseDeclaringPom = z.output<
  typeof mavenLicenseDeclaringPomSchema
>;

const mavenLicenseDiagnosticShape = {
  code: stringSchema as typeof stringSchema,
  field: stringSchema as typeof stringSchema,
  declaringPom:
    mavenLicenseDeclaringPomNullableSchema as typeof mavenLicenseDeclaringPomNullableSchema,
};
const mavenLicenseDiagnosticSchema: z.ZodObject<
  typeof mavenLicenseDiagnosticShape
> = z.object(mavenLicenseDiagnosticShape);
const mavenLicenseDiagnosticArraySchema: z.ZodArray<
  typeof mavenLicenseDiagnosticSchema
> = z.array(mavenLicenseDiagnosticSchema);
export type MavenLicenseDiagnostic = z.output<
  typeof mavenLicenseDiagnosticSchema
>;

const mavenLicenseEntryShape = {
  original: mavenLicenseValuesSchema as typeof mavenLicenseValuesSchema,
  resolved: mavenLicenseValuesSchema as typeof mavenLicenseValuesSchema,
  declaringPom:
    mavenLicenseDeclaringPomNullableSchema as typeof mavenLicenseDeclaringPomNullableSchema,
  diagnostics:
    mavenLicenseDiagnosticArraySchema as typeof mavenLicenseDiagnosticArraySchema,
};
const mavenLicenseEntrySchema: z.ZodObject<typeof mavenLicenseEntryShape> =
  z.object(mavenLicenseEntryShape);
const mavenLicenseEntryArraySchema: z.ZodArray<typeof mavenLicenseEntrySchema> =
  z.array(mavenLicenseEntrySchema);
export type MavenLicenseEntry = z.output<typeof mavenLicenseEntrySchema>;

const mavenLicenseInventoryShape = {
  complete: booleanSchema as typeof booleanSchema,
  entries: mavenLicenseEntryArraySchema as typeof mavenLicenseEntryArraySchema,
  diagnostics:
    mavenLicenseDiagnosticArraySchema as typeof mavenLicenseDiagnosticArraySchema,
};
const mavenLicenseInventorySchema: z.ZodObject<
  typeof mavenLicenseInventoryShape
> = z.object(mavenLicenseInventoryShape);
const mavenLicenseInventoryNullableSchema: z.ZodNullable<
  typeof mavenLicenseInventorySchema
> = mavenLicenseInventorySchema.nullable();
export type MavenLicenseInventory = z.output<
  typeof mavenLicenseInventorySchema
>;

const publisherLicenseObservationShape = {
  source: stringSchema as typeof stringSchema,
  scope: stringSchema as typeof stringSchema,
  field: stringSchema as typeof stringSchema,
  version: nullableStringSchema as typeof nullableStringSchema,
  statements: stringsSchema as typeof stringsSchema,
  relation: stringSchema as typeof stringSchema,
  status: stringSchema as typeof stringSchema,
  mavenLicenses:
    mavenLicenseInventoryNullableSchema as typeof mavenLicenseInventoryNullableSchema,
};
const publisherLicenseObservationSchema: z.ZodObject<
  typeof publisherLicenseObservationShape
> = z.object(publisherLicenseObservationShape);
export type PublisherLicenseObservation = z.output<
  typeof publisherLicenseObservationSchema
>;

const publisherLicenseIssueShape = {
  code: stringSchema as typeof stringSchema,
  offset: nullableIntegerSchema as typeof nullableIntegerSchema,
  identifier: nullableStringSchema as typeof nullableStringSchema,
};
const publisherLicenseIssueSchema: z.ZodObject<
  typeof publisherLicenseIssueShape
> = z.object(publisherLicenseIssueShape);
const publisherLicenseIssueArraySchema: z.ZodArray<
  typeof publisherLicenseIssueSchema
> = z.array(publisherLicenseIssueSchema);
export type PublisherLicenseIssue = z.output<
  typeof publisherLicenseIssueSchema
>;

const publisherLicenseInterpretationShape = {
  syntax: stringSchema as typeof stringSchema,
  status: stringSchema as typeof stringSchema,
  expression: nullableStringSchema as typeof nullableStringSchema,
  interpretationMethods: stringsSchema as typeof stringsSchema,
  issues:
    publisherLicenseIssueArraySchema as typeof publisherLicenseIssueArraySchema,
};
const publisherLicenseInterpretationSchema: z.ZodObject<
  typeof publisherLicenseInterpretationShape
> = z.object(publisherLicenseInterpretationShape);
export type PublisherLicenseInterpretation = z.output<
  typeof publisherLicenseInterpretationSchema
>;

const publisherLicenseAssessmentShape = {
  relationship: stringSchema as typeof stringSchema,
  observation:
    publisherLicenseObservationSchema as typeof publisherLicenseObservationSchema,
  interpretation:
    publisherLicenseInterpretationSchema as typeof publisherLicenseInterpretationSchema,
};
const publisherLicenseAssessmentSchema: z.ZodObject<
  typeof publisherLicenseAssessmentShape
> = z.object(publisherLicenseAssessmentShape);
const publisherLicenseAssessmentArraySchema: z.ZodArray<
  typeof publisherLicenseAssessmentSchema
> = z.array(publisherLicenseAssessmentSchema);
export type PublisherLicenseAssessment = z.output<
  typeof publisherLicenseAssessmentSchema
>;

const hexArchiveLicenseEvidenceShape = {
  archiveUrl: stringSchema as typeof stringSchema,
  metadataPath: stringSchema as typeof stringSchema,
  sha256: nullableStringSchema as typeof nullableStringSchema,
  checksumMatches: booleanSchema as typeof booleanSchema,
  checkedAt: nullableStringSchema as typeof nullableStringSchema,
  lastAttemptAt: stringSchema as typeof stringSchema,
  lastAttemptStatus: stringSchema as typeof stringSchema,
};
const hexArchiveLicenseEvidenceSchema: z.ZodObject<
  typeof hexArchiveLicenseEvidenceShape
> = z.object(hexArchiveLicenseEvidenceShape);
const hexArchiveLicenseEvidenceNullableSchema: z.ZodNullable<
  typeof hexArchiveLicenseEvidenceSchema
> = hexArchiveLicenseEvidenceSchema.nullable();
export type HexArchiveLicenseEvidence = z.output<
  typeof hexArchiveLicenseEvidenceSchema
>;

const publisherLicenseEvidenceShape = {
  fileReferences:
    licenseFileReferenceCaptureNullableSchema as typeof licenseFileReferenceCaptureNullableSchema,
  npmLicensing:
    npmLicenseCaptureNullableSchema as typeof npmLicenseCaptureNullableSchema,
  coverage: stringSchema as typeof stringSchema,
  captureStatus: stringSchema as typeof stringSchema,
  status: stringSchema as typeof stringSchema,
  reason: stringSchema as typeof stringSchema,
  controllingIndex: nullableIntegerSchema as typeof nullableIntegerSchema,
  expression: nullableStringSchema as typeof nullableStringSchema,
  displayValue: nullableStringSchema as typeof nullableStringSchema,
  observations:
    publisherLicenseAssessmentArraySchema as typeof publisherLicenseAssessmentArraySchema,
  archiveEvidence:
    hexArchiveLicenseEvidenceNullableSchema as typeof hexArchiveLicenseEvidenceNullableSchema,
};
const publisherLicenseEvidenceSchema: z.ZodObject<
  typeof publisherLicenseEvidenceShape
> = z.object(publisherLicenseEvidenceShape);
export type PublisherLicenseEvidence = z.output<
  typeof publisherLicenseEvidenceSchema
>;

const sourceLicenseFileShape = {
  path: stringSchema as typeof stringSchema,
  detectedLicenses: stringsSchema as typeof stringsSchema,
};
const sourceLicenseFileSchema: z.ZodObject<typeof sourceLicenseFileShape> =
  z.object(sourceLicenseFileShape);
const sourceLicenseFileArraySchema: z.ZodArray<typeof sourceLicenseFileSchema> =
  z.array(sourceLicenseFileSchema);
export type SourceLicenseFile = z.output<typeof sourceLicenseFileSchema>;

const sourceLicenseEvidenceShape = {
  provider: stringSchema as typeof stringSchema,
  method: stringSchema as typeof stringSchema,
  url: stringSchema as typeof stringSchema,
  checkedAt: stringSchema as typeof stringSchema,
  status: stringSchema as typeof stringSchema,
  files: sourceLicenseFileArraySchema as typeof sourceLicenseFileArraySchema,
};
const sourceLicenseEvidenceSchema: z.ZodObject<
  typeof sourceLicenseEvidenceShape
> = z.object(sourceLicenseEvidenceShape);
const sourceLicenseEvidenceNullableSchema: z.ZodNullable<
  typeof sourceLicenseEvidenceSchema
> = sourceLicenseEvidenceSchema.nullable();
export type SourceLicenseEvidence = z.output<
  typeof sourceLicenseEvidenceSchema
>;

const repositoryLicenseQualificationShape = {
  kind: stringSchema as typeof stringSchema,
  expression: stringSchema as typeof stringSchema,
  scopeDescription: nullableStringSchema as typeof nullableStringSchema,
};
const repositoryLicenseQualificationSchema: z.ZodObject<
  typeof repositoryLicenseQualificationShape
> = z.object(repositoryLicenseQualificationShape);
const repositoryLicenseQualificationArraySchema: z.ZodArray<
  typeof repositoryLicenseQualificationSchema
> = z.array(repositoryLicenseQualificationSchema);
export type RepositoryLicenseQualification = z.output<
  typeof repositoryLicenseQualificationSchema
>;

const repositoryLicenseConclusionShape = {
  expression: stringSchema as typeof stringSchema,
  method: stringSchema as typeof stringSchema,
  statementPath: nullableStringSchema as typeof nullableStringSchema,
  readTarget:
    licenseReadTargetNullableSchema as typeof licenseReadTargetNullableSchema,
  qualifications:
    repositoryLicenseQualificationArraySchema as typeof repositoryLicenseQualificationArraySchema,
};
const repositoryLicenseConclusionSchema: z.ZodObject<
  typeof repositoryLicenseConclusionShape
> = z.object(repositoryLicenseConclusionShape);
const repositoryLicenseConclusionNullableSchema: z.ZodNullable<
  typeof repositoryLicenseConclusionSchema
> = repositoryLicenseConclusionSchema.nullable();
export type RepositoryLicenseConclusion = z.output<
  typeof repositoryLicenseConclusionSchema
>;

const repositoryLicenseOriginalShape = {
  npmLicensing:
    npmLicenseCaptureNullableSchema as typeof npmLicenseCaptureNullableSchema,
  field: stringSchema as typeof stringSchema,
  authoredState: nullableStringSchema as typeof nullableStringSchema,
  declaringPath: nullableStringSchema as typeof nullableStringSchema,
  declaringField: nullableStringSchema as typeof nullableStringSchema,
  declaringReadTarget:
    licenseReadTargetNullableSchema as typeof licenseReadTargetNullableSchema,
  valueOmissionReason: nullableStringSchema as typeof nullableStringSchema,
  path: stringSchema as typeof stringSchema,
  state: stringSchema as typeof stringSchema,
  values: nullableStringsSchema as typeof nullableStringsSchema,
  readTarget: licenseReadTargetSchema as typeof licenseReadTargetSchema,
};
const repositoryLicenseOriginalSchema: z.ZodObject<
  typeof repositoryLicenseOriginalShape
> = z.object(repositoryLicenseOriginalShape);
const repositoryLicenseOriginalArraySchema: z.ZodArray<
  typeof repositoryLicenseOriginalSchema
> = z.array(repositoryLicenseOriginalSchema);
export type RepositoryLicenseOriginal = z.output<
  typeof repositoryLicenseOriginalSchema
>;

const repositoryLicenseManifestShape = {
  fileReferences:
    licenseFileReferenceCaptureNullableSchema as typeof licenseFileReferenceCaptureNullableSchema,
  path: stringSchema as typeof stringSchema,
  name: stringSchema as typeof stringSchema,
  nativeName: stringSchema as typeof stringSchema,
  version: stringSchema as typeof stringSchema,
  readTarget: licenseReadTargetSchema as typeof licenseReadTargetSchema,
  originals:
    repositoryLicenseOriginalArraySchema as typeof repositoryLicenseOriginalArraySchema,
};
const repositoryLicenseManifestSchema: z.ZodObject<
  typeof repositoryLicenseManifestShape
> = z.object(repositoryLicenseManifestShape);
const repositoryLicenseManifestArraySchema: z.ZodArray<
  typeof repositoryLicenseManifestSchema
> = z.array(repositoryLicenseManifestSchema);
export type RepositoryLicenseManifest = z.output<
  typeof repositoryLicenseManifestSchema
>;

const repositoryLicenseFileShape = {
  path: stringSchema as typeof stringSchema,
  sha256: stringSchema as typeof stringSchema,
  license: nullableStringSchema as typeof nullableStringSchema,
  method: stringSchema as typeof stringSchema,
  completeText: booleanSchema as typeof booleanSchema,
  sourceUrl: nullableStringSchema as typeof nullableStringSchema,
  readTarget: licenseReadTargetSchema as typeof licenseReadTargetSchema,
};
const repositoryLicenseFileSchema: z.ZodObject<
  typeof repositoryLicenseFileShape
> = z.object(repositoryLicenseFileShape);
const repositoryLicenseFileArraySchema: z.ZodArray<
  typeof repositoryLicenseFileSchema
> = z.array(repositoryLicenseFileSchema);
export type RepositoryLicenseFile = z.output<
  typeof repositoryLicenseFileSchema
>;

const repositoryLicenseSelectionBlockerShape = {
  path: stringSchema as typeof stringSchema,
  kind: stringSchema as typeof stringSchema,
};
const repositoryLicenseSelectionBlockerSchema: z.ZodObject<
  typeof repositoryLicenseSelectionBlockerShape
> = z.object(repositoryLicenseSelectionBlockerShape);
const repositoryLicenseSelectionBlockerArraySchema: z.ZodArray<
  typeof repositoryLicenseSelectionBlockerSchema
> = z.array(repositoryLicenseSelectionBlockerSchema);
export type RepositoryLicenseSelectionBlocker = z.output<
  typeof repositoryLicenseSelectionBlockerSchema
>;

const repositoryLicenseIncompleteReadShape = {
  path: stringSchema as typeof stringSchema,
  readStatus: stringSchema as typeof stringSchema,
  sourceUrl: nullableStringSchema as typeof nullableStringSchema,
  readTarget: licenseReadTargetSchema as typeof licenseReadTargetSchema,
};
const repositoryLicenseIncompleteReadSchema: z.ZodObject<
  typeof repositoryLicenseIncompleteReadShape
> = z.object(repositoryLicenseIncompleteReadShape);
const repositoryLicenseIncompleteReadArraySchema: z.ZodArray<
  typeof repositoryLicenseIncompleteReadSchema
> = z.array(repositoryLicenseIncompleteReadSchema);
export type RepositoryLicenseIncompleteRead = z.output<
  typeof repositoryLicenseIncompleteReadSchema
>;

const repositoryLicenseFileSelectionShape = {
  status: stringSchema as typeof stringSchema,
  blockers:
    repositoryLicenseSelectionBlockerArraySchema as typeof repositoryLicenseSelectionBlockerArraySchema,
  incompleteReads:
    repositoryLicenseIncompleteReadArraySchema as typeof repositoryLicenseIncompleteReadArraySchema,
};
const repositoryLicenseFileSelectionSchema: z.ZodObject<
  typeof repositoryLicenseFileSelectionShape
> = z.object(repositoryLicenseFileSelectionShape);
const repositoryLicenseFileSelectionNullableSchema: z.ZodNullable<
  typeof repositoryLicenseFileSelectionSchema
> = repositoryLicenseFileSelectionSchema.nullable();
export type RepositoryLicenseFileSelection = z.output<
  typeof repositoryLicenseFileSelectionSchema
>;

const repositoryLicenseEvidenceShape = {
  registry: stringSchema as typeof stringSchema,
  name: stringSchema as typeof stringSchema,
  version: stringSchema as typeof stringSchema,
  repositoryUrl: stringSchema as typeof stringSchema,
  commitSha: stringSchema as typeof stringSchema,
  mode: stringSchema as typeof stringSchema,
  contractRevision: integerSchema as typeof integerSchema,
  currentContract: booleanSchema as typeof booleanSchema,
  nativeManifestVersion: integerSchema as typeof integerSchema,
  status: stringSchema as typeof stringSchema,
  checkedAt: stringSchema as typeof stringSchema,
  lastAttemptAt: stringSchema as typeof stringSchema,
  lastAttemptStatus: stringSchema as typeof stringSchema,
  root: nullableStringSchema as typeof nullableStringSchema,
  basis: nullableStringSchema as typeof nullableStringSchema,
  artifactVerification: stringSchema as typeof stringSchema,
  conclusion:
    repositoryLicenseConclusionNullableSchema as typeof repositoryLicenseConclusionNullableSchema,
  manifests:
    repositoryLicenseManifestArraySchema as typeof repositoryLicenseManifestArraySchema,
  files:
    repositoryLicenseFileArraySchema as typeof repositoryLicenseFileArraySchema,
  fileSelection:
    repositoryLicenseFileSelectionNullableSchema as typeof repositoryLicenseFileSelectionNullableSchema,
};
const repositoryLicenseEvidenceSchema: z.ZodObject<
  typeof repositoryLicenseEvidenceShape
> = z.object(repositoryLicenseEvidenceShape);
const repositoryLicenseEvidenceNullableSchema: z.ZodNullable<
  typeof repositoryLicenseEvidenceSchema
> = repositoryLicenseEvidenceSchema.nullable();
export type RepositoryLicenseEvidence = z.output<
  typeof repositoryLicenseEvidenceSchema
>;

const pubScoreLicenseEvidenceShape = {
  provider: stringSchema as typeof stringSchema,
  method: stringSchema as typeof stringSchema,
  name: stringSchema as typeof stringSchema,
  url: stringSchema as typeof stringSchema,
  scope: stringSchema as typeof stringSchema,
  checkedAt: stringSchema as typeof stringSchema,
  status: stringSchema as typeof stringSchema,
  tags: stringsSchema as typeof stringsSchema,
  identifiers: stringsSchema as typeof stringsSchema,
  lastAttemptAt: stringSchema as typeof stringSchema,
  lastAttemptStatus: stringSchema as typeof stringSchema,
};
const pubScoreLicenseEvidenceSchema: z.ZodObject<
  typeof pubScoreLicenseEvidenceShape
> = z.object(pubScoreLicenseEvidenceShape);
const pubScoreLicenseEvidenceNullableSchema: z.ZodNullable<
  typeof pubScoreLicenseEvidenceSchema
> = pubScoreLicenseEvidenceSchema.nullable();
export type PubScoreLicenseEvidence = z.output<
  typeof pubScoreLicenseEvidenceSchema
>;

const licenseInformationLimitationShape = {
  code: stringSchema as typeof stringSchema,
  source: stringSchema as typeof stringSchema,
  message: stringSchema as typeof stringSchema,
};
const licenseInformationLimitationSchema: z.ZodObject<
  typeof licenseInformationLimitationShape
> = z.object(licenseInformationLimitationShape);
const licenseInformationLimitationArraySchema: z.ZodArray<
  typeof licenseInformationLimitationSchema
> = z.array(licenseInformationLimitationSchema);
export type LicenseInformationLimitation = z.output<
  typeof licenseInformationLimitationSchema
>;

const packageLicenseCompactInformationShape = {
  identifiedExpression: nullableStringSchema as typeof nullableStringSchema,
  displayValue: nullableStringSchema as typeof nullableStringSchema,
  releaseValue: nullableStringSchema as typeof nullableStringSchema,
  kind: stringSchema as typeof stringSchema,
  scope: nullableStringSchema as typeof nullableStringSchema,
  status: stringSchema as typeof stringSchema,
  explanation: stringSchema as typeof stringSchema,
};
export const packageLicenseCompactInformationSchema: z.ZodObject<
  typeof packageLicenseCompactInformationShape
> = z.object(packageLicenseCompactInformationShape);
export type PackageLicenseCompactInformation = z.output<
  typeof packageLicenseCompactInformationSchema
>;

const packageLicenseDetailInformationShape = {
  selectedObservationIndex:
    nullableIntegerSchema as typeof nullableIntegerSchema,
  publisherEvidence:
    publisherLicenseEvidenceSchema as typeof publisherLicenseEvidenceSchema,
  sourceEvidence:
    sourceLicenseEvidenceNullableSchema as typeof sourceLicenseEvidenceNullableSchema,
  repositoryEvidence:
    repositoryLicenseEvidenceNullableSchema as typeof repositoryLicenseEvidenceNullableSchema,
  pubScoreEvidence:
    pubScoreLicenseEvidenceNullableSchema as typeof pubScoreLicenseEvidenceNullableSchema,
  limitations:
    licenseInformationLimitationArraySchema as typeof licenseInformationLimitationArraySchema,
};
export const packageLicenseInformationSchema: z.ZodObject<
  typeof packageLicenseCompactInformationShape &
    typeof packageLicenseDetailInformationShape
> = packageLicenseCompactInformationSchema.extend(
  packageLicenseDetailInformationShape,
);
export type PackageLicenseInformation = z.output<
  typeof packageLicenseInformationSchema
>;

/**
 * Selected assessment and evidence. Added fields remain optional for existing
 * injected service providers; an absent answer is distinct from explicit null.
 * Detailed query mode retains full evidence for both licensing JSON modes.
 */
export interface PackageOverviewLicenseInfo {
  displayValue?: string;
  releaseValue?: string;
  kind?: string;
  scope?: string;
  status?: string;
  identifiedExpression?: string | null;
  explanation?: string;
  selectedObservationIndex?: number | null;
  publisherEvidence?: PublisherLicenseEvidence;
  sourceEvidence?: SourceLicenseEvidence | null;
  repositoryEvidence?: RepositoryLicenseEvidence | null;
  pubScoreEvidence?: PubScoreLicenseEvidence | null;
  limitations?: LicenseInformationLimitation[];
}

/** Omit the three nullable legacy scalars; retain every new evidence value. */
export function normalisePackageOverviewLicenseInfo(
  value: PackageLicenseCompactInformation | PackageLicenseInformation,
): PackageOverviewLicenseInfo {
  return {
    ...value,
    displayValue: value.displayValue ?? undefined,
    releaseValue: value.releaseValue ?? undefined,
    scope: value.scope ?? undefined,
  };
}

const fileReferencesSelection = `
  source scope captureStatus coverage version manifestPath metadataUrl
  references { role field readStatus value valueOmissionReason }
`;
const npmLicensingSelection = `
  source scope captureStatus manifestPath original
  references { pointer url omissionReason readStatus }
`;
const declaringPomSelection =
  "groupId artifactId version repositoryId section index";
const mavenDiagnosticSelection = `code field declaringPom { ${declaringPomSelection} }`;

/** One existing mode switch bounds wire breadth without another acquisition. */
export const PACKAGE_LICENSE_INFORMATION_SELECTION: string = `
  identifiedExpression displayValue releaseValue kind scope status explanation
  ... @include(if: $includeVerboseFields) {
    selectedObservationIndex
    publisherEvidence {
      coverage captureStatus status reason controllingIndex expression displayValue
      fileReferences { ${fileReferencesSelection} }
      npmLicensing { ${npmLicensingSelection} }
      observations {
        relationship
        observation {
          source scope field version statements relation status
          mavenLicenses {
            complete
            entries {
              original { name url distribution comments }
              resolved { name url distribution comments }
              declaringPom { ${declaringPomSelection} }
              diagnostics { ${mavenDiagnosticSelection} }
            }
            diagnostics { ${mavenDiagnosticSelection} }
          }
        }
        interpretation {
          syntax status expression interpretationMethods
          issues { code offset identifier }
        }
      }
      archiveEvidence {
        archiveUrl metadataPath sha256 checksumMatches checkedAt lastAttemptAt lastAttemptStatus
      }
    }
    sourceEvidence { provider method url checkedAt status files { path detectedLicenses } }
    repositoryEvidence {
      registry name version repositoryUrl commitSha mode contractRevision currentContract
      nativeManifestVersion status checkedAt lastAttemptAt lastAttemptStatus root basis artifactVerification
      conclusion {
        expression method statementPath readTarget { ${READ_TARGET_SELECTION} }
        qualifications { kind expression scopeDescription }
      }
      manifests {
        path name nativeName version readTarget { ${READ_TARGET_SELECTION} }
        fileReferences { ${fileReferencesSelection} }
        originals {
          npmLicensing { ${npmLicensingSelection} }
          field authoredState declaringPath declaringField declaringReadTarget { ${READ_TARGET_SELECTION} }
          valueOmissionReason path state values readTarget { ${READ_TARGET_SELECTION} }
        }
      }
      files { path sha256 license method completeText sourceUrl readTarget { ${READ_TARGET_SELECTION} } }
      fileSelection {
        status blockers { path kind }
        incompleteReads { path readStatus sourceUrl readTarget { ${READ_TARGET_SELECTION} } }
      }
    }
    pubScoreEvidence {
      provider method name url scope checkedAt status tags identifiers lastAttemptAt lastAttemptStatus
    }
    limitations { code source message }
  }
`;
