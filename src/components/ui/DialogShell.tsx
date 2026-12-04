'use client';

import { useEffect } from 'react';
import type { ReactNode } from 'react';

/**
 * Every dialog in the app.
 *
 * The two dozen hand-rolled overlays each picked their own scrim, their own
 * radius, a `max-h-[90vh]` that left an empty gutter under short content, and
 * an X in the corner competing with the Cancel button underneath it. The
 * design has one dialog: pinned 70px from the top of the window, centred
 * horizontally, exactly as tall as what is in it, and dismissed from the
 * footer.
 *
 * Direction B (`Dialog · New agent` in design/modern-a.pen): square, on the
 * surface, in the strong line, over the scrim; a title of 32 and a sentence of
 * 16, padding 36/40/32/40, and 26px of air between head, body and foot, with
 * no rule between them.
 */
export function DialogShell({
  open = true,
  onClose,
  title,
  subtitle,
  headerRight,
  width = 620,
  footerLeft,
  footerRight,
  children,
  className = '',
}: {
  /** Consumers that mount conditionally can ignore this. */
  open?: boolean;
  /** Escape and a click on the scrim both call it. */
  onClose: () => void;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Sits opposite the title, top-right of the header band - a mode switch, not an action. */
  headerRight?: ReactNode;
  /** 620-860. Wider than that and the dialog stops reading as a dialog. */
  width?: number;
  /** Secondary action, far left of the footer (Delete, Reset, ...). */
  footerLeft?: ReactNode;
  /** `[Cancel][primary]` in that order - the accent-filled one is rightmost. */
  footerRight?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  const hasHead = Boolean(title || subtitle);
  const hasFoot = Boolean(footerLeft || footerRight);

  return (
    <div className="fixed inset-0 z-[70] bg-scrim" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        // Height comes from the content. The max only exists so a long body
        // scrolls inside the dialog instead of running off the bottom of the
        // window - it is not a fixed height.
        style={{ width }}
        className={`absolute top-[70px] left-1/2 -translate-x-1/2 max-w-[calc(100vw-48px)] max-h-[calc(100vh-120px)] flex flex-col border border-border-accent bg-card ${className}`}
      >
        {hasHead && (
          <div className="px-10 pt-9 shrink-0 flex items-start justify-between gap-4">
            <div className="min-w-0">
              {title && <h2 className="text-[32px] font-semibold leading-[1.1] tracking-[-0.03em] text-foreground">{title}</h2>}
              {subtitle && (
                <p className="mt-2 text-[16px] leading-[1.4] text-text-secondary">{subtitle}</p>
              )}
            </div>
            {headerRight && <div className="shrink-0">{headerRight}</div>}
          </div>
        )}
        <div className={`min-h-0 overflow-y-auto px-10 ${hasHead ? 'pt-[26px]' : 'pt-9'} ${hasFoot ? 'pb-[26px]' : 'pb-8'}`}>{children}</div>
        {hasFoot && (
          <div className="flex items-center justify-between gap-3 px-10 pb-8 shrink-0">
            <div className="flex items-center gap-2.5">{footerLeft}</div>
            <div className="flex items-center gap-2.5">{footerRight}</div>
          </div>
        )}
      </div>
    </div>
  );
}
