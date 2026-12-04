/**
 * Selected-release licensing wire contract. The backend owns interpretation;
 * this module validates and retains its answer, originals and inspection facts.
 */
import { z } from "zod";
import { READ_TARGET_SELECTION } from "./read-target.js";

// Unlike the shared action decoder, evidence keeps every nullable locator leaf.
const licenseReadTargetSchema = z.object({
  target: z.string(),
  path: z.string().nullable(),
  selector: z.string().nullable(),
  startLine: z.number().int().nullable(),
  endLine: z.number().int().nullable(),
});
export type LicenseReadTarget = z.output<typeof licenseReadTargetSchema>;

const licenseFileReferenceSchema = z.object({
  role: z.string(),
  field: z.string(),
  readStatus: z.string(),
  value: z.string().nullable(),
  valueOmissionReason: z.string().nullable(),
});
export type LicenseFileReference = z.output<typeof licenseFileReferenceSchema>;

const licenseFileReferenceCaptureSchema = z.object({
  source: z.string(),
  scope: z.string(),
  captureStatus: z.string(),
  coverage: z.string(),
  version: z.string().nullable(),
  manifestPath: z.string().nullable(),
  metadataUrl: z.string().nullable(),
  references: z.array(licenseFileReferenceSchema),
});
export type LicenseFileReferenceCapture = z.output<
  typeof licenseFileReferenceCaptureSchema
>;

const npmLicenseReferenceSchema = z.object({
  pointer: z.string(),
  url: z.string().nullable(),
  omissionReason: z.string().nullable(),
  readStatus: z.string(),
});
export type NpmLicenseReference = z.output<typeof npmLicenseReferenceSchema>;

const npmLicenseCaptureSchema = z.object({
  source: z.string(),
  scope: z.string(),
  captureStatus: z.string(),
  manifestPath: z.string(),
  original: z.json(),
  references: z.array(npmLicenseReferenceSchema),
});
export type NpmLicenseCapture = z.output<typeof npmLicenseCaptureSchema>;

const mavenLicenseValuesSchema = z.object({
  name: z.string().nullable(),
  url: z.string().nullable(),
  distribution: z.string().nullable(),
  comments: z.string().nullable(),
});
export type MavenLicenseValues = z.output<typeof mavenLicenseValuesSchema>;

const mavenLicenseDeclaringPomSchema = z.object({
  groupId: z.string(),
  artifactId: z.string(),
  version: z.string(),
  repositoryId: z.string(),
  section: z.string(),
  index: z.number().int(),
});
export type MavenLicenseDeclaringPom = z.output<
  typeof mavenLicenseDeclaringPomSchema
>;

const mavenLicenseDiagnosticSchema = z.object({
  code: z.string(),
  field: z.string(),
  declaringPom: mavenLicenseDeclaringPomSchema.nullable(),
});
export type MavenLicenseDiagnostic = z.output<
  typeof mavenLicenseDiagnosticSchema
>;

const mavenLicenseEntrySchema = z.object({
  original: mavenLicenseValuesSchema,
  resolved: mavenLicenseValuesSchema,
  declaringPom: mavenLicenseDeclaringPomSchema.nullable(),
  diagnostics: z.array(mavenLicenseDiagnosticSchema),
});
export type MavenLicenseEntry = z.output<typeof mavenLicenseEntrySchema>;

const mavenLicenseInventorySchema = z.object({
  complete: z.boolean(),
  entries: z.array(mavenLicenseEntrySchema),
  diagnostics: z.array(mavenLicenseDiagnosticSchema),
});
export type MavenLicenseInventory = z.output<
  typeof mavenLicenseInventorySchema
>;

const publisherLicenseObservationSchema = z.object({
  source: z.string(),
  scope: z.string(),
  field: z.string(),
  version: z.string().nullable(),
  statements: z.array(z.string()),
  relation: z.string(),
  status: z.string(),
  mavenLicenses: mavenLicenseInventorySchema.nullable(),
});
export type PublisherLicenseObservation = z.output<
  typeof publisherLicenseObservationSchema
>;

const publisherLicenseIssueSchema = z.object({
  code: z.string(),
  offset: z.number().int().nullable(),
  identifier: z.string().nullable(),
});
export type PublisherLicenseIssue = z.output<
  typeof publisherLicenseIssueSchema
>;

const publisherLicenseInterpretationSchema = z.object({
  syntax: z.string(),
  status: z.string(),
  expression: z.string().nullable(),
  interpretationMethods: z.array(z.string()),
  issues: z.array(publisherLicenseIssueSchema),
});
export type PublisherLicenseInterpretation = z.output<
  typeof publisherLicenseInterpretationSchema
>;

const publisherLicenseAssessmentSchema = z.object({
  relationship: z.string(),
  observation: publisherLicenseObservationSchema,
  interpretation: publisherLicenseInterpretationSchema,
});
export type PublisherLicenseAssessment = z.output<
  typeof publisherLicenseAssessmentSchema
>;

const hexArchiveLicenseEvidenceSchema = z.object({
  archiveUrl: z.string(),
  metadataPath: z.string(),
  sha256: z.string().nullable(),
  checksumMatches: z.boolean(),
  checkedAt: z.string().nullable(),
  lastAttemptAt: z.string(),
  lastAttemptStatus: z.string(),
});
export type HexArchiveLicenseEvidence = z.output<
  typeof hexArchiveLicenseEvidenceSchema
>;

const publisherLicenseEvidenceSchema = z.object({
  fileReferences: licenseFileReferenceCaptureSchema.nullable(),
  npmLicensing: npmLicenseCaptureSchema.nullable(),
  coverage: z.string(),
  captureStatus: z.string(),
  status: z.string(),
  reason: z.string(),
  controllingIndex: z.number().int().nullable(),
  expression: z.string().nullable(),
  displayValue: z.string().nullable(),
  observations: z.array(publisherLicenseAssessmentSchema),
  archiveEvidence: hexArchiveLicenseEvidenceSchema.nullable(),
});
export type PublisherLicenseEvidence = z.output<
  typeof publisherLicenseEvidenceSchema
>;

const sourceLicenseFileSchema = z.object({
  path: z.string(),
  detectedLicenses: z.array(z.string()),
});
export type SourceLicenseFile = z.output<typeof sourceLicenseFileSchema>;

const sourceLicenseEvidenceSchema = z.object({
  provider: z.string(),
  method: z.string(),
  url: z.string(),
  checkedAt: z.string(),
  status: z.string(),
  files: z.array(sourceLicenseFileSchema),
});
export type SourceLicenseEvidence = z.output<
  typeof sourceLicenseEvidenceSchema
>;

const repositoryLicenseQualificationSchema = z.object({
  kind: z.string(),
  expression: z.string(),
  scopeDescription: z.string().nullable(),
});
export type RepositoryLicenseQualification = z.output<
  typeof repositoryLicenseQualificationSchema
>;

const repositoryLicenseConclusionSchema = z.object({
  expression: z.string(),
  method: z.string(),
  statementPath: z.string().nullable(),
  readTarget: licenseReadTargetSchema.nullable(),
  qualifications: z.array(repositoryLicenseQualificationSchema),
});
export type RepositoryLicenseConclusion = z.output<
  typeof repositoryLicenseConclusionSchema
>;

const repositoryLicenseOriginalSchema = z.object({
  npmLicensing: npmLicenseCaptureSchema.nullable(),
  field: z.string(),
  authoredState: z.string().nullable(),
  declaringPath: z.string().nullable(),
  declaringField: z.string().nullable(),
  declaringReadTarget: licenseReadTargetSchema.nullable(),
  valueOmissionReason: z.string().nullable(),
  path: z.string(),
  state: z.string(),
  values: z.array(z.string()).nullable(),
  readTarget: licenseReadTargetSchema,
});
export type RepositoryLicenseOriginal = z.output<
  typeof repositoryLicenseOriginalSchema
>;

const repositoryLicenseManifestSchema = z.object({
  fileReferences: licenseFileReferenceCaptureSchema.nullable(),
  path: z.string(),
  name: z.string(),
  nativeName: z.string(),
  version: z.string(),
  readTarget: licenseReadTargetSchema,
  originals: z.array(repositoryLicenseOriginalSchema),
});
export type RepositoryLicenseManifest = z.output<
  typeof repositoryLicenseManifestSchema
>;

const repositoryLicenseFileSchema = z.object({
  path: z.string(),
  sha256: z.string(),
  license: z.string().nullable(),
  method: z.string(),
  completeText: z.boolean(),
  sourceUrl: z.string().nullable(),
  readTarget: licenseReadTargetSchema,
});
export type RepositoryLicenseFile = z.output<
  typeof repositoryLicenseFileSchema
>;

const repositoryLicenseSelectionBlockerSchema = z.object({
  path: z.string(),
  kind: z.string(),
});
export type RepositoryLicenseSelectionBlocker = z.output<
  typeof repositoryLicenseSelectionBlockerSchema
>;

const repositoryLicenseIncompleteReadSchema = z.object({
  path: z.string(),
  readStatus: z.string(),
  sourceUrl: z.string().nullable(),
  readTarget: licenseReadTargetSchema,
});
export type RepositoryLicenseIncompleteRead = z.output<
  typeof repositoryLicenseIncompleteReadSchema
>;

const repositoryLicenseFileSelectionSchema = z.object({
  status: z.string(),
  blockers: z.array(repositoryLicenseSelectionBlockerSchema),
  incompleteReads: z.array(repositoryLicenseIncompleteReadSchema),
});
export type RepositoryLicenseFileSelection = z.output<
  typeof repositoryLicenseFileSelectionSchema
>;

const repositoryLicenseEvidenceSchema = z.object({
  registry: z.string(),
  name: z.string(),
  version: z.string(),
  repositoryUrl: z.string(),
  commitSha: z.string(),
  mode: z.string(),
  contractRevision: z.number().int(),
  currentContract: z.boolean(),
  nativeManifestVersion: z.number().int(),
  status: z.string(),
  checkedAt: z.string(),
  lastAttemptAt: z.string(),
  lastAttemptStatus: z.string(),
  root: z.string().nullable(),
  basis: z.string().nullable(),
  artifactVerification: z.string(),
  conclusion: repositoryLicenseConclusionSchema.nullable(),
  manifests: z.array(repositoryLicenseManifestSchema),
  files: z.array(repositoryLicenseFileSchema),
  fileSelection: repositoryLicenseFileSelectionSchema.nullable(),
});
export type RepositoryLicenseEvidence = z.output<
  typeof repositoryLicenseEvidenceSchema
>;

const pubScoreLicenseEvidenceSchema = z.object({
  provider: z.string(),
  method: z.string(),
  name: z.string(),
  url: z.string(),
  scope: z.string(),
  checkedAt: z.string(),
  status: z.string(),
  tags: z.array(z.string()),
  identifiers: z.array(z.string()),
  lastAttemptAt: z.string(),
  lastAttemptStatus: z.string(),
});
export type PubScoreLicenseEvidence = z.output<
  typeof pubScoreLicenseEvidenceSchema
>;

const licenseInformationLimitationSchema = z.object({
  code: z.string(),
  source: z.string(),
  message: z.string(),
});
export type LicenseInformationLimitation = z.output<
  typeof licenseInformationLimitationSchema
>;

export const packageLicenseCompactInformationSchema = z.object({
  identifiedExpression: z.string().nullable(),
  displayValue: z.string().nullable(),
  releaseValue: z.string().nullable(),
  kind: z.string(),
  scope: z.string().nullable(),
  status: z.string(),
  explanation: z.string(),
});
export type PackageLicenseCompactInformation = z.output<
  typeof packageLicenseCompactInformationSchema
>;

export const packageLicenseInformationSchema =
  packageLicenseCompactInformationSchema.extend({
    selectedObservationIndex: z.number().int().nullable(),
    publisherEvidence: publisherLicenseEvidenceSchema,
    sourceEvidence: sourceLicenseEvidenceSchema.nullable(),
    repositoryEvidence: repositoryLicenseEvidenceSchema.nullable(),
    pubScoreEvidence: pubScoreLicenseEvidenceSchema.nullable(),
    limitations: z.array(licenseInformationLimitationSchema),
  });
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

/** Omit only the five legacy scalar nulls; retain every new evidence value. */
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
export const PACKAGE_LICENSE_INFORMATION_SELECTION = `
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
