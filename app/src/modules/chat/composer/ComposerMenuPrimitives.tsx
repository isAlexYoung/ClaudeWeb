import type { ReactNode, Ref } from 'react';
import { Check } from 'lucide-react';

import { cn } from '@/shared/utils';
import type { ComposerMenuAnchor } from '@/shared/types';

/**
 * Shared shell for the composer popovers (model/effort and permissions) so both
 * menus share one surface, one heading style and one row style.
 *
 * Used by chat's ComposerModelMenu and ComposerPermissionMenu.
 */
export function ComposerMenuSurface({
  anchor,
  presenceProps,
  menuRef,
  ariaLabel,
  children,
}: {
  anchor: ComposerMenuAnchor;
  presenceProps: { 'data-motion-state': string; 'aria-hidden': boolean | undefined; inert: string | undefined };
  menuRef: Ref<HTMLDivElement>;
  ariaLabel: string;
  children: ReactNode;
}) {
  return (
    <div
      ref={menuRef}
      {...presenceProps}
      role="menu"
      aria-label={ariaLabel}
      className="motion-surface scrollbar-hide fixed z-[100] min-w-48 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl"
      style={{
        right: anchor.right,
        bottom: anchor.bottom,
        maxHeight: anchor.maxHeight,
        maxWidth: anchor.maxWidth,
      }}
    >
      {children}
    </div>
  );
}

/** Used by chat's ComposerModelMenu and ComposerPermissionMenu to label a section of the popover. */
export function ComposerMenuHeading({ children }: { children: ReactNode }) {
  return (
    <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">{children}</p>
  );
}

/** Used by chat's ComposerModelMenu to divide its model and effort sections. */
export function ComposerMenuSeparator() {
  return <div className="my-1 h-px bg-border" aria-hidden />;
}

/** Used by chat's ComposerModelMenu and ComposerPermissionMenu to render one selectable row with its checked state. */
export function ComposerMenuItem({
  label,
  description,
  icon,
  isSelected,
  onSelect,
  role = 'menuitemradio',
  trailing,
  className,
  disabled = false,
  title,
}: {
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  isSelected: boolean;
  onSelect: () => void;
  role?: 'menuitemradio' | 'menuitem';
  trailing?: ReactNode;
  className?: string;
  /** Shown greyed out and not selectable, e.g. a model the account's plan does not include. */
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === 'menuitemradio' ? isSelected : undefined}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      title={title}
      onClick={disabled ? undefined : onSelect}
      className={cn(
        'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm transition-colors',
        disabled
          ? 'cursor-not-allowed text-foreground/40'
          : cn('hover:bg-accent focus-visible:bg-accent focus-visible:outline-none', isSelected ? 'text-foreground' : 'text-foreground/90'),
        className,
      )}
    >
      {icon && <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate leading-5">{label}</span>
        {description && (
          <span className={cn('mt-0.5 block text-xs leading-4', disabled ? 'text-muted-foreground/70' : 'text-muted-foreground')}>{description}</span>
        )}
      </span>
      <span className={cn('mt-0.5 flex min-h-4 shrink-0 items-center justify-center', trailing ? 'min-w-4' : 'h-4 w-4')}>
        {trailing ?? (isSelected ? <Check className="h-3.5 w-3.5 text-foreground" /> : null)}
      </span>
    </button>
  );
}
