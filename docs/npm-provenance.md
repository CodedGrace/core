# npm release provenance

Deploy the trusted publisher in #298 before enabling this gate. The public
npm package must point to the public GitHub repository in its repository
metadata. The version-tag workflow requests npm provenance through
`NPM_CONFIG_PROVENANCE`. Local publish defaults are unchanged. The publisher
uses its existing GitHub OIDC permission and needs network access to npm,
GitHub and Sigstore. The separate GitHub build attestation covers dist files.

Before creating a GitHub release, the Ubuntu runner uses npm and jq to check
the exact published version for an npm attestation URL and SLSA provenance
predicate. This metadata check does not verify signatures. Missing data,
a signature-only response or registry errors block release after five
attempts. Inspect the same metadata with the actual version substituted.

```sh
npm view sorokit-core@0.1.0 dist.attestations --json --registry=https://registry.npmjs.org/
```

If propagation was delayed, rerun only the failed GitHub release job.
If provenance is absent, fix publisher settings and cut a new version.
Do not republish an existing version. Registries without attestation
support are outside this public npm release path.
