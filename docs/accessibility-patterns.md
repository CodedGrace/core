# Accessibility Patterns

This document describes the accessibility standards applied throughout sorokit-core examples and the devtools extension. It was introduced as part of [#351](https://github.com/neche-alt/core/issues/351).

---

## Rule: Never use color as the only means of conveying status

Using color alone to communicate state (e.g., a green dot for "connected", a red dot for "error") excludes users who:

- have color-vision deficiency (affects ~8 % of males with Northern European ancestry),
- use high-contrast or forced-colors display modes,
- rely on a screen reader that announces text, not visual properties.

**WCAG 2.1 Success Criterion 1.4.1 (Use of Color, Level A)** requires that color is not the _sole_ means of conveying information, indicating an action, prompting a response, or distinguishing a visual element.

---

## Pattern: Pair color with a text label and/or semantic icon

Every status indicator must include at least one of:

1. **A visible text label** — e.g., "Connected", "Error".
2. **A Unicode symbol** that carries meaning independently of color — e.g., `✓`, `✗`, `●`, `○`.

Both should be used together wherever space permits.

### Devtools extension badges

The timeline badge in `packages/devtools-extension/panel.js` now renders a symbol prefix alongside the text:

| Status  | Badge text |
|---------|------------|
| start   | ▶ start    |
| ok      | ✓ ok       |
| error   | ✗ error    |

Each timeline `<li>` also carries an `aria-label` and `title` of the form `"{operation}, {status}"` (e.g., `"submitTransaction, ok"`) so assistive technology can announce the full event.

### React components

`examples/react-wallet-connect/src/AccessibleStatusText.tsx` exports the canonical helpers:

```tsx
import { STATUS_ICONS, StatusIndicator } from "./AccessibleStatusText";

const { icon, label } = STATUS_ICONS["connected"]; // { icon: "●", label: "Connected" }

<StatusIndicator status="connected" icon={icon} label={label} />
```

`StatusIndicator` renders:

- A `<span aria-hidden="true">` for the visual icon (keeps the DOM tidy for sighted users).
- A `<VisuallyHidden>` sibling that screen readers announce instead.
- A visible `<span>` with the text label.
- A container `<span role="status" aria-label="…">` that combines icon meaning and label.

---

## `aria-live` regions for dynamic status changes

When status changes at runtime (e.g., wallet connecting → connected), inject the update into an `aria-live` region so screen readers announce it without requiring focus movement.

```tsx
import { useStatusAnnouncer } from "./AccessibleStatusText";

function WalletStatus({ status }: { status: string }) {
  const { changed, announcement } = useStatusAnnouncer(status);

  return (
    <>
      <StatusIndicator status={status} icon={STATUS_ICONS[status]?.icon ?? "?"} label={status} />
      {/* Screen-reader-only live region */}
      <span aria-live="polite" aria-atomic="true" style={{ position: "absolute", left: -9999 }}>
        {changed ? announcement : ""}
      </span>
    </>
  );
}
```

Guidelines for `aria-live`:

- Use `aria-live="polite"` for non-urgent state changes (most connection statuses).
- Use `aria-live="assertive"` only for critical errors that interrupt the user immediately.
- Always set `aria-atomic="true"` on short status messages so the entire text is re-read on update rather than a diff.

---

## `VisuallyHidden` utility

Both the React helpers and the devtools CSS expose a visually-hidden pattern. Use it whenever you need text that is audible but invisible:

**CSS class** (`packages/devtools-extension/panel.css`):

```css
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
```

**React component** (`AccessibleStatusText.tsx`):

```tsx
<VisuallyHidden>Connected</VisuallyHidden>
```

Do **not** use `display: none` or `visibility: hidden` for screen-reader-only text — both hide content from assistive technology as well.

---

## Reference

- WCAG 2.1 SC 1.4.1 — Use of Color: <https://www.w3.org/WAI/WCAG21/Understanding/use-of-color.html>
- WCAG 2.1 SC 4.1.3 — Status Messages: <https://www.w3.org/WAI/WCAG21/Understanding/status-messages.html>
- MDN `aria-live`: <https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Attributes/aria-live>
