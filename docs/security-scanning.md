# Security Scanning

Trivy scans run automatically on every push and pull request to `main` or
`develop`, and on a weekly schedule every Monday at 07:00 UTC.

## What is scanned

| Scan type | Trigger | Blocking |
|-----------|---------|----------|
| Filesystem (critical/high) | push, PR | Yes – fails CI |
| Filesystem (advisory, all severities) | push, PR | No – report only |
| Filesystem (weekly, critical+) | schedule | Yes – alerts on new CVEs |

## Viewing reports

Scan reports are uploaded as GitHub Actions artifacts on every run:

- `trivy-fs-sarif-<run>` – SARIF format, viewable in the Security tab
- `trivy-fs-advisory-<run>` – full JSON advisory report
- `trivy-weekly-sarif-<run>` – weekly full-severity report (90-day retention)

## Accepting a known CVE

**Do not accept CVEs without deliberate review.**

1. Add the CVE ID to `.trivyignore` with a comment explaining:
   - Why it does not apply or cannot be fixed right now
   - Who reviewed and approved it
   - The review date
2. The PR adding the ignore entry must be reviewed and merged before CI will
   pass for that finding.

Example entry:

```
CVE-2021-44228  # Log4Shell – no Java runtime in this project – reviewed by @alice 2024-06-01
```

## Weekly alerts

The scheduled weekly scan runs against the latest code on `main`. If new
critical or high CVEs are introduced between regular PRs (for example via a
newly published advisory for an existing dependency), the weekly run fails and
GitHub notifies repository watchers.

## Local scanning

Install Trivy: https://aquasecurity.github.io/trivy/

```bash
# Blocking scan (mirrors CI)
trivy fs . --severity CRITICAL,HIGH --exit-code 1 --ignorefile .trivyignore

# Advisory scan (all severities, non-blocking)
trivy fs . --severity CRITICAL,HIGH,MEDIUM,LOW --exit-code 0
```
