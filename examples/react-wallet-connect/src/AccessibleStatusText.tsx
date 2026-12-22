/**
 * AccessibleStatusText.tsx
 *
 * Establishes the accessible status-indicator pattern for sorokit-core examples.
 * Never convey status through color alone — always pair color with a text label
 * and/or a semantic Unicode icon so the information is available to users who
 * cannot distinguish colors (color-blindness, high-contrast mode, screen readers).
 *
 * Implements GitHub issue #351: "Avoid color-only status communication in SDK examples".
 */

import React, { useRef } from "react";

// ─── STATUS_ICONS ─────────────────────────────────────────────────────────────

/**
 * Maps common status names to a Unicode icon and a spoken label.
 * Use these instead of bare color to represent state.
 */
export const STATUS_ICONS: Record<string, { icon: string; label: string }> = {
  connected:    { icon: "●", label: "Connected" },
  connecting:   { icon: "◌", label: "Connecting" },
  disconnected: { icon: "○", label: "Disconnected" },
  failed:       { icon: "✗", label: "Failed" },
  error:        { icon: "✗", label: "Error" },
  pending:      { icon: "⏳", label: "Pending" },
  confirmed:    { icon: "✓", label: "Confirmed" },
};

// ─── VisuallyHidden ───────────────────────────────────────────────────────────

const visuallyHiddenStyle: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

/**
 * Renders children in a visually hidden span so only screen readers see them.
 * Use this to provide text alternatives for visual-only indicators.
 */
export function VisuallyHidden({ children }: { children: React.ReactNode }) {
  return <span style={visuallyHiddenStyle}>{children}</span>;
}

// ─── StatusIndicator ──────────────────────────────────────────────────────────

export interface StatusIndicatorProps {
  /** A key from STATUS_ICONS, or any status string. */
  status: string;
  /** The human-readable label displayed next to the icon. */
  label: string;
  /** The Unicode icon character to display. */
  icon: string;
}

/**
 * Renders an accessible status indicator that pairs a visual icon with a
 * text label.  The icon is hidden from assistive technology; a visually-hidden
 * span provides the spoken equivalent so screen readers announce both the icon
 * meaning and the label without duplication.
 *
 * @example
 * const { icon, label } = STATUS_ICONS["connected"];
 * <StatusIndicator status="connected" icon={icon} label={label} />
 */
export function StatusIndicator({ status, label, icon }: StatusIndicatorProps) {
  const entry = STATUS_ICONS[status];
  const spokenIcon = entry?.label ?? status;
  const combinedAriaLabel = `${spokenIcon}: ${label}`;

  return (
    <span role="status" aria-label={combinedAriaLabel} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      {/* Visual icon — hidden from AT; VisuallyHidden sibling provides the spoken text */}
      <span aria-hidden="true">{icon}</span>
      <VisuallyHidden>{spokenIcon}</VisuallyHidden>

      {/* Visible text label */}
      <span>{label}</span>
    </span>
  );
}

// ─── useStatusAnnouncer ───────────────────────────────────────────────────────

export interface StatusAnnouncerResult {
  /** True when the status changed since the last render. */
  changed: boolean;
  /** A string suitable for injecting into an aria-live region. */
  announcement: string;
}

/**
 * Tracks status changes and surfaces an announcement string for aria-live regions.
 *
 * @example
 * const { changed, announcement } = useStatusAnnouncer(walletStatus.status);
 * // Render <div aria-live="polite" aria-atomic="true">{changed ? announcement : ""}</div>
 */
export function useStatusAnnouncer(status: string): StatusAnnouncerResult {
  const prevRef = useRef<string | null>(null);
  const changed = prevRef.current !== null && prevRef.current !== status;
  prevRef.current = status;

  return {
    changed,
    announcement: `Status changed to: ${status}`,
  };
}
