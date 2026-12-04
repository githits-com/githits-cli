/** Human licensing presentation shared by pkg_info and the CLI overview. */
import type {
  LicenseFileReferenceCapture,
  LicenseReadTarget,
  MavenLicenseDeclaringPom,
  MavenLicenseInventory,
  NpmLicenseCapture,
  PackageIdentity,
  PackageOverviewLicenseInfo,
  PublisherLicenseEvidence,
  RepositoryLicenseEvidence,
} from "@githits/core-internal";
import { renderReadTarget } from "./read-target-text.js";
import { shellQuoteExact } from "./shell-quote.js";
import {
  literalMarkdownLines,
  sanitizeTerminalText,
  wrapTerminalProse,
} from "./terminal-text.js";

export interface PackageLicenseTextOptions {
  syntax: "cli" | "mcp";
  verbose?: boolean;
  width?: number;
}
export interface PackageLicensePresentation {
  headline: string;
  /** Answer context placed near the overview header. */
  text: string;
  /** Detailed evidence placed after the ordinary overview. */
  evidence: string;
}
interface LicenseTextContext {
  lines: string[];
  syntax: "cli" | "mcp";
  width: number;
}

/** Use the backend answer; display strings and individual files never decide it. */
export function formatPackageLicense(
  pkg: PackageIdentity,
  options: PackageLicenseTextOptions,
): PackageLicensePresentation {
  const info = pkg.licenseInfo;
  const established = info?.identifiedExpression != null;
  const headline = established
    ? `${info.identifiedExpression} (identified; ${origin(info.kind)})`
    : info?.identifiedExpression === null
      ? "License not identified"
      : "License information unavailable";
  const context: LicenseTextContext = {
    lines: [],
    syntax: options.syntax,
    width: options.width ?? 80,
  };
  if (!established) {
    const label =
      info?.identifiedExpression === undefined
        ? (info?.releaseValue ?? info?.displayValue ?? pkg.license)
        : (info.releaseValue ?? info.displayValue);
    if (label) {
      if (
        info?.identifiedExpression === undefined ||
        info.kind === "UNKNOWN_ORIGIN"
      ) {
        prose(context, `Unverified label: ${label} (origin unknown)`);
      } else if (info.releaseValue != null) {
        prose(
          context,
          `Release terms (${origin(info.kind)}; ${info.status ?? "status unrecorded"}): ${label}`,
        );
      } else {
        prose(context, `License context (${scope(info.scope)}): ${label}`);
      }
    }
  }
  if (info?.explanation && (!established || options.verbose))
    prose(context, info.explanation);
  if (!established && !options.verbose && pkg.version && pkg.registry) {
    const target = `${pkg.registry.toLowerCase()}:${pkg.name}@${pkg.version}`;
    raw(
      context,
      "License details",
      options.syntax === "cli"
        ? `githits pkg info ${shellQuoteExact(target)} --verbose`
        : `pkg_info target=${JSON.stringify(target)} verbose=true`,
    );
  }
  const evidence: LicenseTextContext = { ...context, lines: [] };
  if (options.verbose && info) appendEvidence(evidence, info);
  return {
    headline: sanitizeTerminalText(headline),
    text: context.lines.join("\n"),
    evidence: evidence.lines.join("\n"),
  };
}

function origin(kind: string | undefined): string {
  switch (kind) {
    case "PUBLISHER_DECLARATION":
      return "publisher declaration";
    case "REPOSITORY_DETECTION":
      return "repository evidence";
    case "PROVIDER_DETECTION":
      return "provider detection";
    case "CONTEXT":
      return "context";
    case "UNKNOWN_ORIGIN":
      return "origin unknown";
    default:
      return kind ?? "source unrecorded";
  }
}
function scope(value: string | undefined): string {
  switch (value) {
    case "PACKAGE":
      return "package metadata";
    case "REPOSITORY":
      return "repository context";
    case "REPOSITORY_MANIFEST":
      return "repository manifest context";
    case "RELEASE":
      return "release";
    default:
      return value ?? "scope unrecorded";
  }
}
function prose(context: LicenseTextContext, text: string): void {
  context.lines.push(...wrapTerminalProse(text, context.width));
}
function raw(context: LicenseTextContext, label: string, value: string): void {
  context.lines.push(sanitizeTerminalText(`${label}: ${value}`));
}
function literal(
  context: LicenseTextContext,
  label: string,
  value: string,
): void {
  prose(context, `${label}:`);
  context.lines.push(...literalMarkdownLines(value));
}
function section(context: LicenseTextContext, label: string): void {
  if (context.lines.length) context.lines.push("");
  prose(context, label);
}
/** Normalize optional action arguments only in this text-only view. */
function action(
  context: LicenseTextContext,
  value: LicenseReadTarget | null,
): void {
  if (!value) return;
  raw(
    context,
    "Read",
    renderReadTarget(
      {
        target: value.target,
        ...(value.path === null ? {} : { path: value.path }),
        ...(value.selector === null ? {} : { selector: value.selector }),
        ...(value.startLine === null ? {} : { startLine: value.startLine }),
        ...(value.endLine === null ? {} : { endLine: value.endLine }),
      },
      context.syntax,
    ),
  );
}

/** Keep the capture time once when the last attempt describes that same instant. */
function appendAttempt(
  context: LicenseTextContext,
  label: string,
  checkedAt: string | null,
  attemptedAt: string,
  status: string,
): void {
  prose(
    context,
    `${label}: ${status}${attemptedAt === checkedAt ? "" : ` at ${attemptedAt}`}`,
  );
}

function appendEvidence(
  context: LicenseTextContext,
  info: PackageOverviewLicenseInfo,
): void {
  if (info.limitations?.length) {
    section(context, "License limitations");
    for (const limit of info.limitations)
      prose(context, `${limit.source}: ${limit.message}`);
  }
  if (info.publisherEvidence)
    appendPublisher(
      context,
      info.publisherEvidence,
      info.selectedObservationIndex,
    );
  if (info.repositoryEvidence)
    appendRepository(context, info.repositoryEvidence);
  if (info.sourceEvidence) {
    const evidence = info.sourceEvidence;
    section(
      context,
      `Provider detections (provider: ${evidence.provider}; status: ${evidence.status})`,
    );
    prose(
      context,
      `Method: ${evidence.method}; checked: ${evidence.checkedAt}`,
    );
    raw(context, "Provider URL", evidence.url);
    for (const file of evidence.files) {
      raw(context, "Provider file", file.path);
      raw(context, "Detected licenses", JSON.stringify(file.detectedLicenses));
    }
  }
  if (info.pubScoreEvidence) {
    const evidence = info.pubScoreEvidence;
    section(
      context,
      `Pub package context (package: ${evidence.name}; status: ${evidence.status})`,
    );
    prose(
      context,
      `Source: ${evidence.provider}; method: ${evidence.method}; scope: ${evidence.scope}`,
    );
    raw(context, "Score URL", evidence.url);
    raw(context, "Original tags", JSON.stringify(evidence.tags));
    raw(
      context,
      "Recognized identifiers",
      JSON.stringify(evidence.identifiers),
    );
    raw(context, "Captured", evidence.checkedAt);
    appendAttempt(
      context,
      "Last score attempt",
      evidence.checkedAt,
      evidence.lastAttemptAt,
      evidence.lastAttemptStatus,
    );
  }
}

function appendPublisher(
  context: LicenseTextContext,
  evidence: PublisherLicenseEvidence,
  selected: number | null | undefined,
): void {
  section(
    context,
    `Publisher declarations (coverage: ${evidence.coverage}; capture: ${evidence.captureStatus}; declaration: ${evidence.status})`,
  );
  if (evidence.reason) prose(context, `Reason: ${evidence.reason}`);
  const absent = new Map<string, string[]>();
  const keyFor = (index: number): string | undefined => {
    const assessment = evidence.observations[index];
    if (!assessment) return undefined;
    const value = assessment.observation;
    return value.status === "ABSENT" &&
      value.statements.length === 0 &&
      value.mavenLicenses === null
      ? JSON.stringify([
          value.source,
          value.scope,
          value.version,
          assessment.relationship,
        ])
      : undefined;
  };
  evidence.observations.forEach((value, index) => {
    const key = keyFor(index);
    if (key !== undefined)
      absent.set(key, [...(absent.get(key) ?? []), value.observation.field]);
  });
  evidence.observations.forEach((value, index) => {
    const observation = value.observation;
    const attribution = `source: ${observation.source}; scope: ${observation.scope}${observation.version === null ? "" : `; version: ${observation.version}`}; relationship: ${value.relationship}`;
    const key = keyFor(index);
    if (key !== undefined) {
      const fields = absent.get(key);
      if (fields) {
        const selectedObservation =
          selected == null ? undefined : evidence.observations[selected];
        const selectedField =
          selectedObservation && selected != null && key === keyFor(selected)
            ? ` (selected observation: ${selectedObservation.observation.field})`
            : "";
        raw(
          context,
          `Absent fields (${attribution})`,
          `${fields.join(", ")}${selectedField}`,
        );
        absent.delete(key);
      }
      return;
    }
    prose(
      context,
      `Observation (${attribution}; state: ${observation.status})${index === selected ? " (selected observation)" : ""}`,
    );
    raw(context, "Field", observation.field);
    for (const statement of observation.statements)
      literal(context, "Original", statement);
    const interpretation = value.interpretation;
    const methods = interpretation.interpretationMethods.filter(
      (method) => method !== interpretation.status,
    );
    prose(
      context,
      `${interpretation.expression === null ? "Interpretation" : `Interpreted expression: ${interpretation.expression}`} (status: ${interpretation.status}; syntax: ${interpretation.syntax}; relation: ${observation.relation}${methods.length ? `; methods: ${methods.join(", ")}` : ""})`,
    );
    for (const issue of value.interpretation.issues)
      prose(
        context,
        `Statement issue: ${issue.code}${issue.identifier === null ? "" : ` (${issue.identifier})`}${issue.offset === null ? "" : ` at offset ${issue.offset}`}`,
      );
    if (observation.mavenLicenses)
      appendMaven(context, observation.mavenLicenses);
  });
  if (evidence.fileReferences)
    appendReferences(context, evidence.fileReferences);
  if (evidence.npmLicensing) appendNpm(context, evidence.npmLicensing);
  if (evidence.archiveEvidence) {
    const archive = evidence.archiveEvidence;
    raw(context, "Hex archive metadata", archive.metadataPath);
    prose(context, `Archive checksum matches: ${archive.checksumMatches}`);
    raw(context, "Archive URL", archive.archiveUrl);
    if (archive.sha256 !== null)
      raw(context, "Archive SHA-256", archive.sha256);
    if (archive.checkedAt !== null) raw(context, "Captured", archive.checkedAt);
    appendAttempt(
      context,
      "Last archive attempt",
      archive.checkedAt,
      archive.lastAttemptAt,
      archive.lastAttemptStatus,
    );
  }
}

function appendReferences(
  context: LicenseTextContext,
  capture: LicenseFileReferenceCapture,
): void {
  prose(
    context,
    `File references (source: ${capture.source}; scope: ${capture.scope}${capture.version === null ? "" : `; version: ${capture.version}`}; capture: ${capture.captureStatus}; coverage: ${capture.coverage})`,
  );
  if (capture.manifestPath !== null)
    raw(context, "Reference manifest", capture.manifestPath);
  if (capture.metadataUrl !== null)
    raw(context, "Publisher metadata URL", capture.metadataUrl);
  for (const reference of capture.references) {
    prose(
      context,
      `Reference (role: ${reference.role}; read outcome: ${reference.readStatus})`,
    );
    raw(context, "Reference field", reference.field);
    if (reference.value !== null)
      literal(context, "Reference", reference.value);
    if (reference.valueOmissionReason !== null)
      prose(context, `Reference omission: ${reference.valueOmissionReason}`);
  }
}
function appendNpm(
  context: LicenseTextContext,
  capture: NpmLicenseCapture,
): void {
  prose(
    context,
    `npm fields (source: ${capture.source}; scope: ${capture.scope}; capture: ${capture.captureStatus})`,
  );
  raw(context, "npm manifest", capture.manifestPath);
  literal(
    context,
    "Native npm originals",
    JSON.stringify(capture.original, null, 2),
  );
  for (const reference of capture.references) {
    raw(context, "Reference pointer", reference.pointer);
    prose(context, `Read outcome: ${reference.readStatus}`);
    if (reference.url !== null) raw(context, "Reference URL", reference.url);
    if (reference.omissionReason !== null)
      prose(context, `Reference omission: ${reference.omissionReason}`);
  }
}
function pomLabel(pom: MavenLicenseDeclaringPom): string {
  return `${pom.groupId}:${pom.artifactId}@${pom.version} (repository: ${pom.repositoryId}; section: ${pom.section}; entry ${pom.index})`;
}
function appendMaven(
  context: LicenseTextContext,
  inventory: MavenLicenseInventory,
): void {
  prose(
    context,
    `Maven license inventory: ${inventory.complete ? "complete" : "incomplete"}`,
  );
  for (const entry of inventory.entries) {
    if (entry.declaringPom)
      raw(context, "Declaring POM", pomLabel(entry.declaringPom));
    for (const [label, values] of [
      ["Original", entry.original],
      ["Resolved", entry.resolved],
    ] as const) {
      for (const [field, value] of Object.entries(values))
        if (value !== null) literal(context, `${label} ${field}`, value);
    }
    for (const diagnostic of entry.diagnostics)
      raw(
        context,
        `Maven ${diagnostic.field}`,
        `${diagnostic.code}${diagnostic.declaringPom ? `; ${pomLabel(diagnostic.declaringPom)}` : ""}`,
      );
  }
  for (const diagnostic of inventory.diagnostics)
    raw(
      context,
      `Maven ${diagnostic.field}`,
      `${diagnostic.code}${diagnostic.declaringPom ? `; ${pomLabel(diagnostic.declaringPom)}` : ""}`,
    );
}

function sameReadTarget(
  left: LicenseReadTarget,
  right: LicenseReadTarget,
): boolean {
  return (
    left.target === right.target &&
    left.path === right.path &&
    left.selector === right.selector &&
    left.startLine === right.startLine &&
    left.endLine === right.endLine
  );
}

function appendRepository(
  context: LicenseTextContext,
  evidence: RepositoryLicenseEvidence,
): void {
  section(context, `Repository license evidence (status: ${evidence.status})`);
  raw(
    context,
    "Subject",
    `${evidence.registry.toLowerCase()}:${evidence.name}@${evidence.version}`,
  );
  raw(
    context,
    "Source root",
    evidence.root === null
      ? "unqualified"
      : evidence.root === ""
        ? "(repository root)"
        : evidence.root,
  );
  if (evidence.basis !== null)
    prose(context, `Selection basis: ${evidence.basis}`);
  raw(context, "Repository URL", evidence.repositoryUrl);
  raw(context, "Commit", evidence.commitSha);
  prose(
    context,
    `Source assessment: ${evidence.currentContract ? "evaluated under current rules" : "historical capture; no current conclusion"}`,
  );
  prose(
    context,
    evidence.artifactVerification === "not_checked"
      ? "Published artifact: not verified"
      : `Published artifact verification: ${evidence.artifactVerification}`,
  );
  raw(context, "Checked", evidence.checkedAt);
  appendAttempt(
    context,
    "Last source attempt",
    evidence.checkedAt,
    evidence.lastAttemptAt,
    evidence.lastAttemptStatus,
  );
  if (evidence.conclusion) {
    const conclusion = evidence.conclusion;
    prose(
      context,
      `Independent source conclusion: ${conclusion.expression} (method: ${conclusion.method})`,
    );
    if (conclusion.statementPath !== null)
      raw(context, "Statement path", conclusion.statementPath);
    action(context, conclusion.readTarget);
    for (const qualification of conclusion.qualifications) {
      prose(
        context,
        `Source qualification (kind: ${qualification.kind}): ${qualification.expression}`,
      );
      if (qualification.scopeDescription !== null)
        literal(context, "Scope", qualification.scopeDescription);
    }
  }
  for (const manifest of evidence.manifests) {
    raw(context, "Manifest", manifest.path);
    prose(
      context,
      `Manifest identity: ${manifest.name}@${manifest.version}; native name: ${manifest.nativeName}`,
    );
    action(context, manifest.readTarget);
    for (const original of manifest.originals) {
      raw(context, "Original field", original.field);
      raw(context, "Context path", original.path);
      prose(
        context,
        `State: ${original.state}${original.authoredState === null ? "" : `; authored: ${original.authoredState}`}`,
      );
      for (const value of original.values ?? [])
        literal(context, "Value", value);
      if (!sameReadTarget(original.readTarget, manifest.readTarget))
        action(context, original.readTarget);
      if (original.declaringPath !== null)
        raw(context, "Declaring path", original.declaringPath);
      if (original.declaringField !== null)
        raw(context, "Declaring field", original.declaringField);
      action(context, original.declaringReadTarget);
      if (original.valueOmissionReason !== null)
        prose(context, `Value omission: ${original.valueOmissionReason}`);
      if (original.npmLicensing) appendNpm(context, original.npmLicensing);
    }
    if (manifest.fileReferences)
      appendReferences(context, manifest.fileReferences);
  }
  for (const file of evidence.files) {
    raw(context, "File", file.path);
    prose(
      context,
      `Detection: ${file.license ?? "not identified"}; method: ${file.method}; read: ${file.completeText ? "complete" : "incomplete"}`,
    );
    raw(context, "SHA-256", file.sha256);
    if (file.sourceUrl !== null) raw(context, "Source URL", file.sourceUrl);
    action(context, file.readTarget);
  }
  const selection = evidence.fileSelection;
  prose(
    context,
    `File selection: ${selection === null ? "unrecorded" : `${selection.status} (supported filename scope)`}`,
  );
  if (selection) {
    for (const blocker of selection.blockers) {
      raw(context, "Blocker", blocker.path);
      prose(context, `Entry kind: ${blocker.kind}`);
    }
    for (const read of selection.incompleteReads) {
      raw(context, "Incomplete read", read.path);
      prose(context, `Read outcome: ${read.readStatus}`);
      if (read.sourceUrl !== null) raw(context, "Source URL", read.sourceUrl);
      action(context, read.readTarget);
    }
  }
}
