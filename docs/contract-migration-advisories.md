# Contract Migration Advisories from Declared Version Metadata (#371)

Knowing that a deployed contract's declared version differs from the version your application
was built against is only half an answer. You still need to know how to migrate stored state
and which call sites to change before the next invocation.

`sorokit-core` turns declared version metadata plus application-declared migration steps into
a structured advisory: the ordered recipe when one is known, or an explicit classification
when it is not. Advisories never execute anything — applying them stays with your code.

## Advisory statuses

| Status | Meaning |
| --- | --- |
| `current` | Declared versions match; no migration is required. |
| `advised` | A declared recipe connects the versions; `steps` lists it in order. |
| `unknown-version` | Current or target version metadata is missing/unparseable — the transition cannot be classified. |
| `unknown-transition` | Both versions are known and ordered forward, but the declared steps do not connect them (a hop is missing). |
| `unsupported-transition` | A downgrade; declared steps only move forward. |

Unknown and unsupported are deliberately distinct: `unknown-version` says the metadata itself
cannot be interpreted, while `unknown-transition` and `unsupported-transition` say the
versions are understood but no supported recipe covers the move.

## Declaring migration steps

```ts
import type { DeclaredContractMigrationStep } from "sorokit-core";

const steps: DeclaredContractMigrationStep[] = [
  {
    fromVersion: "1.0.0",
    toVersion: "1.1.0",
    summary: "Router fee accounting changed",
    stateActions: ["Re-key cached pool addresses under the new fee bucket"],
    apiActions: ["Pass the explicit fee policy to router invocations"],
    breaking: false,
  },
  {
    fromVersion: "1.1.0",
    toVersion: "2.0.0",
    summary: "Router interface renamed",
    stateActions: ["Re-key cached pair addresses to the new router address"],
    apiActions: ["Replace buildSwapTransaction with buildPathPayment"],
    breaking: true,
  },
];
```

Each step is plain data: `stateActions` describe stored-state migrations the application must
apply manually, `apiActions` describe call-site changes, and `breaking` marks hops that remove
or change existing signatures.

## Requesting an advisory

```ts
import {
  recommendContractMigrationAdvisory,
  formatContractMigrationAdvisory,
  contractMigrationAdvisoryFromSnapshots,
} from "sorokit-core";

const advisory = recommendContractMigrationAdvisory({
  currentVersion: "1.0.0",
  targetVersion: "2.0.0",
  steps,
});

if (advisory.status === "advised") {
  console.log(advisory.path); // ["1.0.0", "1.1.0", "2.0.0"]
  for (const step of advisory.steps) {
    await applyStateMigrations(step.stateActions); // your code, your approval
    updateCallSites(step.apiActions);
  }
} else if (advisory.status === "unknown-transition") {
  console.log(advisory.reason); // names the versions and the missing hops
}
```

Multi-step transitions resolve through the declared chain: requesting `1.0.0 → 2.0.0` above
returns both hops in order, and `advisory.breaking` is `true` because one hop is declared
breaking. When several chains connect the same pair, the shortest declared chain wins, so
recipes stay deterministic regardless of declaration order.

Snapshots built by the contract metadata compatibility module carry declared version metadata,
so advisories plug directly into that workflow:

```ts
const advisory = contractMigrationAdvisoryFromSnapshots({
  baseline: cachedSnapshot,  // declares version: "1.0.0"
  candidate: freshSnapshot, // declares version: "2.0.0"
  steps,
});
```

Snapshots without declared version metadata classify as `unknown-version`; fingerprints are
never interpreted as versions.

## Guarantees

- **Advisories never execute migrations.** `requiresManualMigration` is always `true`; this
  module performs no I/O, mutates nothing, and invokes no migration hooks.
- **Inputs stay intact.** Recommendation is read-only over the declared steps; caller arrays
  are copied into the result, never modified.
- **Classifications stay explicit.** Unresolvable transitions return an explanatory
  `reason` naming the unresolved metadata rather than a success-shaped fallback or a guessed
  recipe.
- **Log-safe rendering.** `formatContractMigrationAdvisory` prints statuses, versions, and
  declared action text only — no payloads or secrets.

## Network and ledger assumptions

Recipe resolution is offline: it compares declared version strings and never contacts an RPC
or Horizon endpoint, so it makes no claim about what is currently deployed. Declared versions
are advisory metadata, not proof of interface compatibility — combine advisories with the
contract metadata compatibility check (fingerprints and method diffs) and the contract
version verification workflow before acting, and treat diagnostics as input to review rather
than a replacement for contract authorization or audit review.
