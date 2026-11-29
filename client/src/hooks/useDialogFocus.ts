import { useEffect, useRef } from 'react';
import { lockDocumentScroll } from './documentScrollLock.js';

export function useModalScrollLock(open: boolean): void {
  useEffect(() => { if (open) return lockDocumentScroll(); }, [open]);
}

/** Keep keyboard focus in an open modal and return it to its trigger on close. */
export function useDialogFocus(open: boolean, onClose: () => void, canClose = true) {
  const root = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<{ previous: HTMLElement | null }>({ previous: null });
  if (open && !root.current && typeof document !== 'undefined') {
    returnFocus.current.previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  const actions = useRef({ onClose, canClose });
  actions.current = { onClose, canClose };
  useEffect(() => {
    const dialog = root.current;
    if (!open || !dialog) return;
    const unlockScroll = lockDocumentScroll();
    const previous = returnFocus.current.previous || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const elements = () => Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'))
      .filter(element => element.getClientRects().length > 0 && !element.closest('[hidden], [inert], fieldset[disabled]'));
    if (!dialog.contains(document.activeElement)) (elements()[0] || dialog).focus();
    const handleKey = (event: KeyboardEvent) => {
      if (!dialog.contains(document.activeElement)) return;
      if (event.key === 'Escape' && actions.current.canClose) { event.preventDefault(); actions.current.onClose(); }
      if (event.key !== 'Tab') return;
      const controls = elements();
      const first = controls[0]; const last = controls[controls.length - 1];
      if (!first) { event.preventDefault(); dialog.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      unlockScroll();
      if (previous?.isConnected && (dialog.contains(document.activeElement) || document.activeElement === document.body)) previous.focus({ preventScroll: true });
    };
  }, [open]);
  return root;
}
