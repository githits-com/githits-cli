import { z } from "zod";

/** Proof that a vcpkg port version's source contains an upstream fix. */
export interface VerifiedSourceFix {
  version: string;
  /** Verbose text and full JSON only. */
  candidateSourceSha?: string;
  fixSha?: string;
}

export const verifiedSourceFixSchema: z.ZodType<VerifiedSourceFix> = z.object({
  version: z.string(),
  candidateSourceSha: z.string().optional(),
  fixSha: z.string().optional(),
});

/** Only Related advisories of vcpkg ports have one. */
export function verifiedSourceFixSelection(commits: boolean): string {
  return `verifiedSourceFix { version${commits ? " candidateSourceSha fixSha" : ""} }`;
}
