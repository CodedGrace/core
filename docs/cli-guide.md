# sorokit CLI guide

A reference for contributors and SDK users who want to interact with Stellar
networks from the command line using the sorokit-core CLI.

---

## Table of contents

1. [Installation and build](#installation-and-build)
2. [Running the CLI](#running-the-cli)
3. [Command reference](#command-reference)
   - [account](#sorokit-account-address)
   - [tx](#sorokit-tx-hash)
   - [fund](#sorokit-fund-address)
   - [pay](#sorokit-pay-destination-amount)
   - [contract deploy](#sorokit-contract-deploy-wasmpath)
   - [config](#sorokit-config---set-keyvalue)
4. [Configuration](#configuration)
5. [Safety boundaries](#safety-boundaries)
6. [Error output](#error-output)
7. [Known limitations](#known-limitations)
8. [End-to-end testnet walkthrough](#end-to-end-testnet-walkthrough)

---

## Installation and build

The CLI lives in `packages/cli/` and links against the local `sorokit-core`
build, so the root package must be compiled first.

```bash
# 1. Build the root sorokit-core library
cd /workspaces/core
npm run build

# 2. Install and build the CLI
cd packages/cli
npm install
npm run build
```

After `npm run build` succeeds, the compiled entry point is at
`packages/cli/dist/index.js`.

---

## Running the CLI

**Without installing globally** — run directly with Node:

```bash
node dist/index.js <command> [options]
```

**With a global `sorokit` binary** — link the package once:

```bash
cd packages/cli
npm link
# now usable anywhere as:
sorokit <command> [options]
```

The examples below use `sorokit` for readability. Substitute
`node dist/index.js` if you have not linked it.

---

## Command reference

Every command accepts `--json` for machine-readable output.
On error, the process exits with code `1`.

---

### `sorokit account <address>`

Shows the sequence number, subentry count, and balances for a Stellar account.
Calls `client.account.get(address)` internally.

**Syntax**

```
sorokit account <address> [--json]
```

**Example — human output**

```
$ sorokit account GABC...WXYZ
sequence: 123456789
subentryCount: 2
balances:
  assetCode: XLM
  balance: 9975.0000000
```

**Example — JSON output**

```
$ sorokit account GABC...WXYZ --json
{
  "sequence": "123456789",
  "subentryCount": 2,
  "balances": [
    {
      "assetCode": "XLM",
      "balance": "9975.0000000"
    }
  ]
}
```

Does not require a secret key.

---

### `sorokit tx <hash>`

Shows the status of a transaction by its hash.
Calls `client.transaction.getStatus(hash)` internally.

**Syntax**

```
sorokit tx <hash> [--json]
```

**Example — human output**

```
$ sorokit tx a1b2c3...
hash: a1b2c3...
status: SUCCESS
ledger: 4567890
```

**Example — JSON output**

```
$ sorokit tx a1b2c3... --json
{
  "hash": "a1b2c3...",
  "status": "SUCCESS",
  "ledger": 4567890
}
```

Does not require a secret key.

---

### `sorokit fund <address>`

Funds a testnet or futurenet account via Friendbot. Mainnet has no faucet;
running this against `network=mainnet` exits with an error immediately without
making any network request.

Friendbot endpoints used internally:
- testnet: `https://friendbot.stellar.org`
- futurenet: `https://friendbot-futurenet.stellar.org`

**Syntax**

```
sorokit fund <address> [--json]
```

**Example — human output**

```
$ sorokit fund GABC...WXYZ
address: GABC...WXYZ
network: testnet
hash: d4e5f6...
```

**Example — JSON output**

```
$ sorokit fund GABC...WXYZ --json
{
  "address": "GABC...WXYZ",
  "network": "testnet",
  "hash": "d4e5f6..."
}
```

**Error — wrong network**

```
$ sorokit config --set network=mainnet
$ sorokit fund GABC...WXYZ
Error: Friendbot funding is not available on "mainnet" (mainnet has no faucet). Switch networks with `sorokit config --set network=testnet`.
```

Does not require a secret key.

---

### `sorokit pay <destination> <amount>`

Builds, signs offline, and submits a native XLM payment from the configured
(or overridden) account. Amount is in XLM.

**Syntax**

```
sorokit pay <destination> <amount> [--secret <S...>] [--memo <text>] [--json]
```

| Option | Description |
|---|---|
| `--secret <S...>` | Use this secret key instead of the one in `config.json`. The key is not written to disk. |
| `--memo <text>` | Attach a text memo to the transaction. |
| `--json` | Emit machine-readable JSON output. |

**Example — human output**

```
$ sorokit pay GDEF...UVWX 25
hash: a1b2c3...
status: SUCCESS
ledger: 4567891
```

**Example — JSON output**

```
$ sorokit pay GDEF...UVWX 25 --json
{
  "hash": "a1b2c3...",
  "status": "SUCCESS",
  "ledger": 4567891
}
```

**Example — with memo and inline secret**

```
$ sorokit pay GDEF...UVWX 10 --memo "invoice-42" --secret SABCDE...
```

Requires a secret key (via `sorokit config --set secret=S...` or `--secret`).

---

### `sorokit contract deploy <wasmPath>`

Reads a compiled `.wasm` file, builds a contract-deploy transaction via
`buildContractDeploy`, signs offline, and submits it. Prints the transaction
hash on success.

**The resulting contract ID is not computed locally.** Look it up by passing
the printed hash to `sorokit tx <hash>` or a block explorer after the
transaction confirms. See [Known limitations](#known-limitations).

**Syntax**

```
sorokit contract deploy <wasmPath> [--secret <S...>] [--json]
```

| Option | Description |
|---|---|
| `--secret <S...>` | Use this secret key instead of the one in `config.json`. The key is not written to disk. |
| `--json` | Emit machine-readable JSON output. |

**Example — human output**

```
$ sorokit contract deploy ./my_contract.wasm
hash: g7h8i9...
status: SUCCESS
note: Deployment submitted. This CLI does not yet compute the resulting contract ID locally — look it up by transaction hash via `sorokit tx <hash>` or a block explorer.
```

**Example — JSON output**

```
$ sorokit contract deploy ./my_contract.wasm --json
{
  "hash": "g7h8i9...",
  "status": "SUCCESS",
  "note": "Deployment submitted. This CLI does not yet compute the resulting contract ID locally — look it up by transaction hash via `sorokit tx <hash>` or a block explorer."
}
```

Requires a secret key (via `sorokit config --set secret=S...` or `--secret`).

---

### `sorokit config [--set key=value]`

Shows the current configuration or sets a single config value.
Config is stored at `~/.sorokit/config.json` (file mode `0600`, directory mode
`0700`). The secret key is always masked in display output.

**Syntax**

```
sorokit config [--set <key>=<value>] [--json]
```

**Valid keys**

| Key | Description | Example value |
|---|---|---|
| `network` | Active network | `testnet`, `mainnet`, `futurenet` |
| `secret` | Stellar secret seed used to sign transactions | `SABCD...` |
| `horizonUrl` | Override the Horizon endpoint | `https://horizon.stellar.org` |
| `rpcUrl` | Override the Soroban RPC endpoint | `https://soroban-rpc.example.com` |

**Valid networks:** `mainnet`, `testnet`, `futurenet`. Any other value is rejected.

**Show current config**

```
$ sorokit config
path: /home/user/.sorokit/config.json
network: testnet
secret: SABC...WXYZ
```

The `secret` field shows only the first four and last four characters. The
full value is never printed.

**Set a value**

```
$ sorokit config --set network=testnet
path: /home/user/.sorokit/config.json
network: testnet

$ sorokit config --set secret=SABCDE...
path: /home/user/.sorokit/config.json
network: testnet
secret: SABC...CDE.
```

The command always prints the resulting config (with secret masked) after
writing, so you can verify the change took effect.

**JSON output**

```
$ sorokit config --json
{
  "path": "/home/user/.sorokit/config.json",
  "network": "testnet",
  "secret": "SABC...WXYZ"
}
```

---

## Configuration

The config file is `~/.sorokit/config.json`:

```json
{
  "network": "testnet",
  "secret": "SABCDE...",
  "horizonUrl": "https://your-horizon.example",
  "rpcUrl": "https://your-rpc.example"
}
```

The file is written with mode `0600` (owner-read/write only) and its parent
directory with mode `0700`. Do not share this file or check it into version
control — it contains your unencrypted secret key.

**Default values**

| Key | Default |
|---|---|
| `network` | `testnet` |
| `secret` | _(none)_ |
| `horizonUrl` | _(derived from network)_ |
| `rpcUrl` | _(derived from network)_ |

If `~/.sorokit/config.json` does not exist, `loadConfig()` returns the
defaults without error.

---

## Safety boundaries

### Secret key required

`pay` and `contract deploy` both require a secret key. Without one the
command exits immediately:

```
Error: No secret key configured. Run `sorokit config --set secret=S...` first, or pass --secret S... directly to this command.
```

Pass `--secret S...` to override for a single call without writing the key
to disk.

### Mainnet requires explicit opt-in

The default network is `testnet`. To use mainnet:

```bash
sorokit config --set network=mainnet
```

Switching back:

```bash
sorokit config --set network=testnet
```

Always confirm which network is active before signing and submitting
transactions:

```bash
sorokit config
```

### `fund` is testnet/futurenet only

Mainnet has no Friendbot faucet. Running `sorokit fund` while `network=mainnet`
returns an error immediately — no HTTP request is made.

### Config file holds secrets

`~/.sorokit/config.json` contains your secret seed in plain text. Keep its
permissions at `0600` (the CLI sets this on write). Do not share it, copy it
into CI environment variables, or commit it to version control. For
non-interactive use, prefer `--secret S...` passed as an environment-variable
expansion (`--secret "$SOROKIT_SECRET"`) rather than storing the key on disk.

---

## Error output

All errors exit with code `1`.

**Human format** (written to stderr):

```
Error: <message>
```

**JSON format** (`--json`, written to stderr):

```json
{"error": "<message>"}
```

The JSON error body is always a single `"error"` key, so it can be tested
reliably in scripts:

```bash
result=$(sorokit account GABC...WXYZ --json 2>&1)
if echo "$result" | grep -q '"error"'; then
  echo "Command failed: $result"
fi
```

---

## Known limitations

**`contract deploy` does not print the resulting contract ID.**
Stellar derives a deployed contract's address from the deployer account and
salt, but no helper for that derivation exists yet in sorokit-core. The
command prints the submission's transaction hash. Use `sorokit tx <hash>` or a
block explorer to find the contract ID after the transaction confirms. The
Soroban CLI (`soroban contract deploy`) does print the ID directly if you need
it inline.

**No real compiled Soroban `.wasm` tested.**
No Rust/Soroban toolchain is available in this environment to produce a
compiled WASM file. The validation paths (missing file, etc.) were verified
directly; the full happy path relies on `sorokit-core`'s own
`buildContractDeploy()`, which has test coverage in `src/tests/`.

**Windows is untested.**
The CLI uses only `node:fs`, `node:path`, and `node:os` — no shell-specific
behavior. It is expected to work on Windows, but was not run there.

---

## End-to-end testnet walkthrough

This example creates a fresh testnet keypair, funds it, confirms the balance,
sends a payment, and checks the transaction.

```bash
# 1. Point the CLI at testnet (the default; shown explicitly for clarity)
sorokit config --set network=testnet

# 2. Generate a keypair. Use the Stellar Lab or the Stellar SDK's Keypair.random()
#    to produce a fresh G.../S... pair. Set the secret once:
sorokit config --set secret=SABCDE...

# 3. Fund the account via Friendbot
sorokit fund GABC...WXYZ

# 4. Confirm the funded balance
sorokit account GABC...WXYZ
# → sequence: 0
# → subentryCount: 0
# → balances:
#     assetCode: XLM
#     balance: 10000.0000000

# 5. Send 25 XLM to another account
sorokit pay GDEF...UVWX 25
# → hash: a1b2c3...
# → status: SUCCESS
# → ledger: 4567891

# 6. Verify the transaction
sorokit tx a1b2c3...
# → hash: a1b2c3...
# → status: SUCCESS
# → ledger: 4567891

# 7. Check the updated balance
sorokit account GABC...WXYZ
# → balance: 9974.9999900  (25 XLM sent + base fee)
```

To deploy a Soroban contract in the same session:

```bash
# Secret is already set from step 2 above
sorokit contract deploy ./my_contract.wasm
# → hash: g7h8i9...
# → status: SUCCESS
# → note: Deployment submitted. This CLI does not yet compute the resulting
#          contract ID locally — look it up by transaction hash via
#          `sorokit tx <hash>` or a block explorer.

sorokit tx g7h8i9...
# → look for the contractId field in the response or consult a block explorer
```
