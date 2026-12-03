import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

const SIZE_CLASS = { md: '', lg: 'modal-lg', xl: 'modal-xl' };

/**
 * Accessible modal dialog: role=dialog, labelled title, Escape to close,
 * focus moved into the dialog and restored on close, basic focus trap.
 *
 * `portal` renders the dialog into document.body so it escapes any ancestor
 * stacking context (e.g. animated `.page` wrappers) and always sits above the
 * app sidebar/topbar. Left opt-in because admin modals rely on `.admin-shell`
 * ancestor styling.
 */
export function Modal({ open, title, onClose, children, footer, size = 'md', className = '', portal = false }) {
  const titleId = useId();
  const ref = useRef(null);
  const lastFocus = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    lastFocus.current = document.activeElement;
    const node = ref.current;
    const focusable = () =>
      node?.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') || [];
    (focusable()[0] || node)?.focus();

    const onKey = (e) => {
      if (e.key === 'Escape') closeRef.current?.();
      if (e.key === 'Tab') {
        const els = Array.from(focusable());
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      lastFocus.current?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const dialog = (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={ref}
        className={`modal ${SIZE_CLASS[size] || ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal-header">
          <h3 id={titleId}>{title}</h3>
          {onClose && (
            <button type="button" className="btn-ghost btn-sm btn-icon no-print" onClick={onClose} aria-label="Close dialog">
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );

  return portal ? createPortal(dialog, document.body) : dialog;
}

export default Modal;
