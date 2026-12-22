# Packed consumer check

With Node 22, Corepack and registry access, run the same steps as CI from
the repository root on Linux or macOS.

```sh
corepack yarn install --immutable
corepack yarn build
bash .github/check-consumer.sh
```

The check packs the current build, installs the archive and required Stellar
peer outside the checkout, then loads every public entry in ESM and CommonJS.
Only the temporary consumer resolves a fresh lockfile. Install scripts are
disabled there. A missing declaration or runtime target names the affected
export and condition. Check the build entries and package files list before
retrying. Installation and module evaluation errors also fail the job.
