# Accessible Multi-Signature Collection Progress Example

Reference framework-agnostic UI renderer (`#342`) that turns a `MultiSigProgressView` into accessible HTML with ARIA progressbar semantics, polite/assertive live-region announcements, explicit public-key labels, and clear representation of collected, pending, failed, threshold-met, blocked, and cancelled states.

## Files

| File | Purpose |
| --- | --- |
| `src/MultiSigProgressView.ts` | Escaped, semantic HTML renderer (`renderMultiSigProgressHtml`) consuming `MultiSigProgressView` from `sorokit-core` |

## Documentation & Tests

- Full guide: [docs/multisig-collection-progress.md](../../docs/multisig-collection-progress.md)
- Deterministic tests: `src/tests/multiSigProgress.test.ts`

## Typechecking

```bash
npx tsc --noEmit -p examples/multisig-progress/tsconfig.json
```
