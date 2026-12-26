# Soroban Authorization Invocation Trees

Simulation can return one or more authorization entries for nested contract
calls. `buildAuthorizationInvocationTree` relates every invocation to its
parent and exposes missing or mismatched public diagnostic data.

```ts
import { buildAuthorizationInvocationTree } from "sorokit-core";

const tree = buildAuthorizationInvocationTree(authEntry);
console.log(tree.root);
for (const node of tree.nodes) {
  console.log({
    id: node.id,
    parentId: node.parentId,
    depth: node.depth,
    path: node.path,
    contractId: node.contractId,
    functionName: node.functionName,
    args: node.args,
    credentialStatus: node.credentialStatus,
  });
}

console.log(tree.missingAuthorizationData);
console.log(tree.mismatchedAuthorizationData);
```

The result preserves the original entry in `raw`. Missing and mismatched fields
are reported explicitly; the helper does not infer a signature, approve a
credential, or replace contract authorization checks.
