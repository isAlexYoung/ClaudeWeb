import * as React from 'react';
import { Puzzle } from 'lucide-react';

import { ICONS } from '@/modules/plugins/sharedIcons';
import { cn } from '@/shared/utils';

/*
 * Components ClaudeWeb shares with React plugins through `@claudeweb/ui`
 * (capability `shared-ui-v2`), beside Button, Card, Dialog, Input and the rest
 * in shared/ui. They live here because only plugins render them; they follow the
 * host's theme tokens, so a plugin view looks like the rest of the app in every
 * theme and in right-to-left languages.
 */

type SwitchProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> & {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
};

/** An on/off switch (`role="switch"`). Give it an `aria-label` or a `<label>`. */
export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  ({ checked, onCheckedChange, className, disabled, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      data-state={checked ? 'checked' : 'unchecked'}
      onClick={() => onCheckedChange?.(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-primary' : 'bg-input',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none block h-4 w-4 rounded-full bg-background shadow transition-transform',
          checked ? 'translate-x-[18px] rtl:-translate-x-[18px]' : 'translate-x-0.5 rtl:-translate-x-0.5',
        )}
      />
    </button>
  ),
);
Switch.displayName = 'Switch';

export type SelectOption = { value: string; label: React.ReactNode; disabled?: boolean };

type SelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value'> & {
  value: string;
  onValueChange?: (value: string) => void;
  /** The choices; or pass `<option>` children yourself. */
  options?: SelectOption[];
};

/** A drop-down choice. A native `<select>`, so keyboards, screen readers and phones handle it as usual. */
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ value, onValueChange, options, className, children, ...props }, ref) => (
    <select
      ref={ref}
      value={value}
      onChange={(event) => onValueChange?.(event.target.value)}
      className={cn(
        'flex h-9 w-full rounded-md border border-input bg-transparent px-2 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    >
      {options?.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>
      ))}
      {children}
    </select>
  ),
);
Select.displayName = 'Select';

type SliderProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'> & {
  value: number;
  onValueChange?: (value: number) => void;
};

/** A range slider over `min`–`max` (default 0–100) in steps of `step`. */
export const Slider = React.forwardRef<HTMLInputElement, SliderProps>(
  ({ value, onValueChange, className, min = 0, max = 100, step = 1, ...props }, ref) => (
    <input
      ref={ref}
      type="range"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(event) => onValueChange?.(Number(event.target.value))}
      className={cn('h-5 w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50', className)}
      {...props}
    />
  ),
);
Slider.displayName = 'Slider';

type TabsContextValue = { value: string; select: (value: string) => void; baseId: string };
const TabsContext = React.createContext<TabsContextValue | null>(null);

function useTabs(component: string): TabsContextValue {
  const context = React.useContext(TabsContext);
  if (!context) throw new Error(`<${component}> must be inside <Tabs>`);
  return context;
}

type TabsProps = React.HTMLAttributes<HTMLDivElement> & {
  /** The open tab, when the plugin keeps it; otherwise `defaultValue` starts it. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
};

/** Tabs: `<Tabs><TabsList><TabsTrigger value="a">A</TabsTrigger></TabsList><TabsContent value="a">…</TabsContent></Tabs>`. */
export function Tabs({ value, defaultValue = '', onValueChange, className, ...props }: TabsProps) {
  const [own, setOwn] = React.useState(defaultValue);
  const baseId = React.useId();
  const current = value ?? own;
  const context = React.useMemo<TabsContextValue>(() => ({
    value: current,
    baseId,
    select: (next) => {
      if (value === undefined) setOwn(next);
      onValueChange?.(next);
    },
  }), [baseId, current, onValueChange, value]);
  return (
    <TabsContext.Provider value={context}>
      <div className={cn('flex flex-col gap-2', className)} {...props} />
    </TabsContext.Provider>
  );
}

/** The row of tab buttons. Arrow keys, Home and End move between them. */
export function TabsList({ className, onKeyDown, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')];
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
    const next = event.key === forward ? (index + 1) % tabs.length
      : event.key === backward ? (index - 1 + tabs.length) % tabs.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? tabs.length - 1
            : -1;
    if (next < 0) return;
    event.preventDefault();
    tabs[next].focus();
    tabs[next].click();
  };
  return (
    <div
      role="tablist"
      className={cn('inline-flex items-center gap-1 rounded-lg bg-muted p-1 text-muted-foreground', className)}
      onKeyDown={move}
      {...props}
    />
  );
}

type TabsTriggerProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { value: string };

export function TabsTrigger({ value, className, onClick, ...props }: TabsTriggerProps) {
  const tabs = useTabs('TabsTrigger');
  const selected = tabs.value === value;
  return (
    <button
      type="button"
      role="tab"
      id={`${tabs.baseId}-tab-${value}`}
      aria-selected={selected}
      aria-controls={`${tabs.baseId}-panel-${value}`}
      tabIndex={selected ? 0 : -1}
      data-state={selected ? 'active' : 'inactive'}
      onClick={(event) => { onClick?.(event); if (!event.defaultPrevented) tabs.select(value); }}
      className={cn(
        'rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
        selected ? 'bg-background text-foreground shadow-sm' : 'hover:text-foreground',
        className,
      )}
      {...props}
    />
  );
}

type TabsContentProps = React.HTMLAttributes<HTMLDivElement> & { value: string };

/** The panel shown while its tab is open; the others are not rendered. */
export function TabsContent({ value, className, ...props }: TabsContentProps) {
  const tabs = useTabs('TabsContent');
  if (tabs.value !== value) return null;
  return (
    <div
      role="tabpanel"
      id={`${tabs.baseId}-panel-${value}`}
      aria-labelledby={`${tabs.baseId}-tab-${value}`}
      className={cn('focus-visible:outline-none', className)}
      {...props}
    />
  );
}

type IconProps = React.SVGAttributes<SVGSVGElement> & {
  /** One of `ICON_NAMES` (sharedIcons.ts); an unknown name draws the puzzle piece. */
  name: string;
  size?: number | string;
  /** Read out by screen readers; without it the icon is decorative. */
  label?: string;
};

export function Icon({ name, size = 16, label, ...props }: IconProps) {
  const Component = Object.prototype.hasOwnProperty.call(ICONS, name) ? ICONS[name] : Puzzle;
  return label
    ? <Component size={size} role="img" aria-label={label} {...props} />
    : <Component size={size} aria-hidden="true" {...props} />;
}

type EmptyStateProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
  /** An icon name from `ICON_NAMES`, or your own element. */
  icon?: string | React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** A button or link below the text. */
  action?: React.ReactNode;
};

/** What a view shows when it has nothing yet: an icon, a line saying so, and what to do about it. */
export function EmptyState({ icon, title, description, action, className, ...props }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center gap-2 px-4 py-6 text-center', className)} {...props}>
      {icon && (
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
          {typeof icon === 'string' ? <Icon name={icon} size={18} /> : icon}
        </span>
      )}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description && <p className="max-w-xs text-xs leading-5 text-muted-foreground">{description}</p>}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}
