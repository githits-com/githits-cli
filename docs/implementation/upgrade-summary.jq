# A decision summary for successful pkg upgrade-review --json responses.
# Preserve errors and incomplete coverage. Missing counts remain unknown.
def support:
  if . == null then null
  else {product, line, status, endsOn, stale,
        sources: ([.securityEvidence[]?.source, .statusEvidence[]?.source] | unique)}
    + (if .stale or .status == "CONFLICTING" or .status == "UNKNOWN"
       then {securityEvidence, statusEvidence, gaps} else {} end)
  end;

def side($which):
  .lifecycle[$which] as $life |
  {version: .[$which + "Version"],
   support: ($life.upstreamSupport | support),
   registry: (($life | del(.upstreamSupport)) +
     (if .security[$which].deprecated == true and
         ($life.findings | length) == 0 and ($life.retainedWarnings | length) == 0
      then (.security[$which] | {deprecated, deprecationReason}) else {} end)),
   direct: (.security[$which] | if . then {affectedCount, unknownVulnerabilityCount, assessmentStatus} else null end)}
  | with_entries(select(.value != {} and .value != null));

if .error or (.reviews | type) != "array" then .
else {filter, reviews: [.reviews[] |
  if .error then . else {registry, name, current: side("current"), target: side("target"),
   added: (.security.added | if . then length else null end),
   fixed: (.security.fixed | if . then length else null end),
   transitive: (.security.transitive | if . then {currentAffected, targetAffected} else null end),
   changes: .changelog.riskCoverage, migrationGuides,
   unknowns: (if (.unknownDetails | length) > 0 then .unknownDetails else .unknowns end)}
   | with_entries(select(.value != null and .value != [])) end
]} | with_entries(select(.value != null))
end
