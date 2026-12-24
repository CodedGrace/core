/**
 * CommonJS consumer fixture (#329).
 *
 * Compiled with `"module": "commonjs"` and `"moduleResolution": "node16"`
 * (see `tsconfig.cjs.json`). Under these settings TypeScript resolves the
 * published package through the same `exports` map a Node.js CommonJS runtime
 * uses, which selects the `types` + `require` conditions instead of the
 * `import` condition exercised by `consumer-fixture.ts`. Compiling this file
 * proves the CommonJS half of the dual build is consumable for both value and
 * type-only imports, independently of the ESM fixture.
 *
 * Type-checked only — never bundled or executed.
 */

import { createSorokitClient, err } from "sorokit-core";
import type { SorokitResult } from "sorokit-core";

import { connectWallet, FreighterAdapter } from "sorokit-core/wallet";
import type { WalletAdapter } from "sorokit-core/wallet";

import { estimateFee } from "sorokit-core/transaction";
import type { SorokitMemo } from "sorokit-core/transaction";

import { createSorokitClient as createFromCore } from "sorokit-core/core";
import type { SorokitClientConfig } from "sorokit-core/core";

void createSorokitClient;
void err;
const _rootResult: SorokitResult<number> | null = null;
void _rootResult;

void connectWallet;
void FreighterAdapter;
const _walletAdapter: WalletAdapter | null = null;
void _walletAdapter;

void estimateFee;
const _txMemo: SorokitMemo | null = null;
void _txMemo;

void createFromCore;
const _coreConfig: SorokitClientConfig | null = null;
void _coreConfig;
