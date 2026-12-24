# Security Audit Policy

## Severity Threshold

Sorokit Core uses a two-tier audit strategy in CI so that actionable dependency
risks are always visible without blocking the build on low-priority advisories.

| Severity | CI behaviour |
|---|---|
| **critical** | Blocking – CI fails |
| **high** | Blocking – CI fails |
| **moderate** | Non-blocking – reported as artifact |
| **low** | Non-blocking – reported as artifact |

## How it works in CI

The `security` job in `.github/workflows/ci.yml` runs two steps:

1. **Blocking check** (`npm audit --audit-level=high`)
   Fails the job when any `high` or `critical` vulnerability is found.
   This is the step that protects every pull request and merge to `main`.

2. **Advisory report** (`npm audit --json > audit-advisory-report.json || true`)
   Always succeeds. Writes a full JSON report (including `moderate` and `low`
   findings) and uploads it as a GitHub Actions artifact called
   `audit-advisory-report` retained for 30 days. The report is accessible from
   the **Actions** summary of every run so reviewers can triage lower-severity
   findings without being blocked.

## Remediation process

1. When the blocking step fails, resolve or override the high/critical
   vulnerability before the PR can be merged.
2. Review the advisory artifact on each run for moderate/low findings and
   open a tracking issue for any that require action.
3. If a vulnerability has no available fix and must be temporarily accepted,
   add an `npm audit` override in `package.json` under the `overrides` or
   `auditConfig.ignoreCves` field (npm ≥ 9) with a comment explaining the
   decision and a planned review date.

## Local audit commands

```bash
# Mirror the blocking CI check locally
npm audit --audit-level=high

# Full advisory report (all severities)
npm audit --json > audit-advisory-report.json

# Human-readable full report
npm audit
```

## Pull request dependency review

Enable the GitHub dependency graph for this public repository. The read-only
Dependency review workflow compares the PR base and head via GitHub's API.
It needs network access to GitHub and runs no package scripts. Inspect its
job summary for affected versions and advisory links, then upgrade or remove
the flagged dependency and commit the updated manifest and lockfile.

A new high or critical advisory on an added dependency version blocks review
in any scope, including development and unknown. A moderate advisory or an
unchanged vulnerable version does not block this comparison. The separate
full audit above can still fail on historical vulnerabilities. API errors
fail review and should be investigated before retrying.

Review license changes manually against the project's MIT distribution
terms. There is no license denylist or advisory exemption by default.
Any temporary exception requires a reviewed change to the action's
`allow-ghsas` with the advisory ID, rationale, owner and expiry in a nearby
comment. Remove it when the fix ships or the exception expires.
