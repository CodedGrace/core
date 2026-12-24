# Release Artifacts

This document describes the release tag verification process used in this repository.

---

## Supported tag formats

The `scripts/verify-release-tag.js` script accepts two tag formats:

| Format    | Example   | Notes                              |
|-----------|-----------|-------------------------------------|
| `vX.Y.Z`  | `v1.2.3`  | Leading `v` is stripped before comparison |
| `X.Y.Z`   | `1.2.3`   | Bare semver, used as-is            |

Both formats are equivalent: the script strips any leading `v` or `V` before comparing to the other values.

---

## What the script validates (in order)

1. **Tag is supplied** — the script reads the tag from `process.argv[2]` first, then falls back to the `GITHUB_REF_NAME` environment variable (set automatically by GitHub Actions on tag pushes). If neither is set, the script exits 1.

2. **Tag looks like semver** — the stripped tag must match `X.Y.Z` (digits and dots). Non-semver tags (e.g. `latest`, `beta`) cause an immediate exit 1 with a descriptive error.

3. **Tag matches `package.json` version** — the stripped tag is compared to the `version` field in `package.json`. A mismatch exits 1 and prints both values so the discrepancy is immediately visible.

4. **`CHANGELOG.md` has a section for the version** — the script looks for a heading of the form `## [X.Y.Z]` (optionally followed by a date). If no such heading is found, the script exits 1 and prints an actionable message telling you what heading to add.

---

## What to do when each check fails

### No tag supplied
```
ERROR: No tag supplied.
  Pass the tag as the first argument:  node scripts/verify-release-tag.js v1.2.3
  Or set the GITHUB_REF_NAME environment variable.
```
**Fix:** Pass the tag explicitly or ensure the workflow sets `GITHUB_REF_NAME`.

---

### Tag does not look like semver
```
ERROR: Tag "latest" does not look like a semver version (expected vX.Y.Z or X.Y.Z).
```
**Fix:** Use a semver tag such as `v1.2.3` or `1.2.3` when creating the release.

---

### Tag/package.json mismatch
```
Release preflight FAILED:
  • Tag/package.json mismatch: Git tag is v0.2.0 but package.json version is 0.1.0
```
**Fix:** Either:
- Bump `package.json` `version` to match the tag you intend to release, **or**
- Delete the mis-tagged release and re-tag after updating `package.json`.

---

### Missing CHANGELOG.md entry
```
Release preflight FAILED:
  • CHANGELOG.md has no section for version 1.2.3.
    Add a "## [1.2.3]" heading to CHANGELOG.md before tagging.
```
**Fix:** Add a release section to `CHANGELOG.md` before pushing the tag:

```markdown
## [1.2.3] - YYYY-MM-DD

### Added
- …

### Fixed
- …
```

The heading must follow the `## [X.Y.Z]` format exactly (brackets required). A date suffix in the form ` - YYYY-MM-DD` is optional.

---

## Automated check (GitHub Actions)

The workflow at `.github/workflows/release-preflight.yml` runs this script automatically on every `v*` tag push. It runs with read-only permissions (`contents: read`) and no publish credentials, so a failing preflight never puts a broken release on npm.

The check runs before any publish step; if it fails, the release is blocked and the error message in the Actions log tells you exactly which value needs to be fixed.
