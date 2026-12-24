/**
 * Accessible HTML renderer for multi-signature collection progress (#342).
 *
 * Uses semantic regions, `role="progressbar"`, `aria-live`, explicit
 * `"Public key"` labels, and non-color status text so keyboard and screen
 * reader users can inspect collected, pending, and failed signers without
 * ever exposing secrets or raw signature blobs.
 *
 * In your own application, replace `"../../../src"` with `"sorokit-core"`.
 */

import type { MultiSigProgressView } from "../../../src";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Render a {@link MultiSigProgressView} as accessible, self-contained HTML.
 * Suitable for SSR, custom elements, DevTools panels, or framework wrappers.
 */
export function renderMultiSigProgressHtml(view: MultiSigProgressView): string {
  const { a11y } = view;
  const rows = view.signers
    .map((signer) => {
      const labelHtml = signer.label
        ? `<span class="signer-label">${escapeHtml(signer.label)}</span> `
        : "";
      const failureHtml =
        signer.status === "failed" && signer.failureReason
          ? `<div class="signer-failure" role="note">Failure: ${escapeHtml(signer.failureReason)}</div>`
          : "";
      return [
        `<li class="signer-row signer-${signer.status}" tabindex="0" aria-label="${escapeHtml(signer.ariaLabel)}">`,
        `  <div class="signer-identity">`,
        `    ${labelHtml}<span class="signer-key-type">Public key</span> `,
        `    <code title="${escapeHtml(signer.publicKey)}">${escapeHtml(signer.displayPublicKey)}</code>`,
        `  </div>`,
        `  <div class="signer-meta">`,
        `    <span class="signer-weight">Weight: ${signer.weight}</span>`,
        `    <span class="signer-status">${escapeHtml(signer.statusLabel)}</span>`,
        `  </div>`,
        failureHtml ? `  ${failureHtml}` : "",
        `</li>`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  return [
    `<section role="${a11y.role}" aria-label="${escapeHtml(a11y.regionLabel)}" data-status="${view.status}">`,
    `  <header class="multisig-header">`,
    `    <h2>${escapeHtml(view.statusLabel)}</h2>`,
    `    <p role="status" aria-live="${a11y.liveRegionPoliteness}">${escapeHtml(a11y.announcement)}</p>`,
    `  </header>`,
    `  <div role="${a11y.progressRole}" aria-valuemin="${a11y.ariaValueMin}" aria-valuemax="${a11y.ariaValueMax}" aria-valuenow="${a11y.ariaValueNow}" aria-valuetext="${escapeHtml(a11y.ariaValueText)}">`,
    `    <span>${view.collectedWeight} / ${view.threshold} required weight (${view.percentComplete}%)</span>`,
    `  </div>`,
    `  <ul class="multisig-signers" aria-label="Declared signer public keys">`,
    rows,
    `  </ul>`,
    `</section>`,
  ].join("\n");
}
