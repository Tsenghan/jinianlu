import { RefObject, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

let openDialogCount = 0;

/**
 * Accessible modal/drawer behaviour:
 * - moves focus into the dialog on open (first [data-autofocus] element, else first focusable);
 * - traps Tab / Shift+Tab inside the dialog;
 * - restores focus to the previously focused element on close;
 * - locks background (body) scrolling while open (ref-counted for stacked dialogs).
 *
 * Escape handling is intentionally NOT done here - each drawer decides (e.g. confirm discard).
 * Usage: `const ref = useRef<HTMLDivElement>(null); useDialogA11y(ref, open);`
 * and render `<div ref={ref} role="dialog" aria-modal="true" aria-labelledby="...">`.
 */
export function useDialogA11y(ref: RefObject<HTMLElement | null>, open: boolean): void {
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previouslyFocused.current = (document.activeElement as HTMLElement) || null;

    openDialogCount += 1;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      const root = ref.current;
      if (!root) return;
      if (root.contains(document.activeElement)) return;
      const preferred = root.querySelector<HTMLElement>('[data-autofocus]');
      const first = preferred || root.querySelector<HTMLElement>(FOCUSABLE);
      (first || root).focus({ preventScroll: true });
    }, 30);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const root = ref.current;
      if (!root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
      openDialogCount = Math.max(0, openDialogCount - 1);
      if (openDialogCount === 0) document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      const toFocus = previouslyFocused.current;
      if (toFocus && document.contains(toFocus)) {
        window.setTimeout(() => toFocus.focus({ preventScroll: true }), 0);
      }
    };
  }, [open, ref]);
}

/** Props that make a non-button element (row / card) keyboard-activatable. */
export function clickableProps(onActivate: () => void, label?: string) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    'aria-label': label,
    onClick: onActivate,
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onActivate();
      }
    },
  };
}
