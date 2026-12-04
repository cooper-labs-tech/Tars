'use client';

import { useCardTitle } from './CardTitle';

/**
 * The band at the top of every screen.
 *
 * Each page used to roll its own - `text-xl lg:text-2xl font-bold` here, a
 * slightly different margin there, and the Dashboard had none at all. The
 * design has one header on every frame: a title, a sentence saying what the
 * screen is for, and the page's actions on the right, aligned to its foot.
 *
 * Direction B (`Header` in the `B · …` frames of design/modern-a.pen): the
 * title in Geist 44/600 at -3%, the sentence at 17 in the secondary ink, 10px
 * apart. The header has no fixed height.
 *
 * The top gutter is the *page container's* job, not this component's: the
 * shell supplies it once so the title lines up across every screen. A page must
 * never re-add top padding around a PageHeader; doing so double-counts the
 * gutter and pushes the title down.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  className = '',
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Right-aligned controls. Use ui/Button so heights match the scale. */
  actions?: React.ReactNode;
  className?: string;
}) {
  // In a card of the new shell, the card's head already says the page's name.
  const cardTitle = useCardTitle();
  const repeatsCard = cardTitle !== null && typeof title === 'string' && title.toLowerCase() === cardTitle.toLowerCase();
  if (repeatsCard && !subtitle && !actions) return null;
  return (
    <header className={`flex items-end justify-between gap-4 pb-8 shrink-0 ${className}`}>
      <div className="min-w-0 flex flex-col gap-2.5">
        {!repeatsCard && <h1 className="text-[44px] font-semibold leading-[1.1] tracking-[-0.03em] text-foreground truncate">{title}</h1>}
        {subtitle && (
          <p className="text-[17px] leading-[1.4] text-text-secondary">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2.5 shrink-0">{actions}</div>}
    </header>
  );
}
