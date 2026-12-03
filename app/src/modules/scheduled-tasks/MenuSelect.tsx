import { Fragment, useId } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

import {
  ScheduledTaskMenu,
  ScheduledTaskMenuDivider,
  ScheduledTaskMenuItem,
  ScheduledTaskMenuLabel,
} from '@/modules/scheduled-tasks/ScheduledTaskMenu';

export type MenuSelectOption<Value extends string> = {
  value: Value;
  label: ReactNode;
  /** A grey second line under the label in the open list. */
  description?: ReactNode;
  disabled?: boolean;
  /** Options sharing a group are listed under that heading, after a divider, like an `<optgroup>`. */
  group?: string;
};

type MenuSelectProps<Value extends string> = {
  value: Value;
  options: ReadonlyArray<MenuSelectOption<Value>>;
  onChange: (value: Value) => void;
  /** The field's name; screen readers hear it followed by the current choice. */
  ariaLabel: string;
  disabled?: boolean;
  /** 'sm' is the compact field used inside lists, such as backup import targets. */
  size?: 'md' | 'sm';
  /** Width and layout classes for the trigger, e.g. `w-full sm:w-48`. */
  className?: string;
  id?: string;
  align?: 'start' | 'end';
};

/**
 * A dropdown field drawn as the same floating menu the sidebar and Scheduled
 * tasks use (rounded panel, check mark on the current choice) instead of the
 * browser's native list, and unfolding from the field when opened. Used by
 * Settings (output style, archive period, backup targets) and the language
 * selector. Keyboard: Enter/Space opens it with the current choice focused,
 * arrow keys move, Enter picks, Escape closes.
 */
export default function MenuSelect<Value extends string>({
  value, options, onChange, ariaLabel, disabled = false, size = 'md', className = '', id, align = 'start',
}: MenuSelectProps<Value>) {
  const labelId = useId();
  const valueId = useId();
  const current = options.find((option) => option.value === value);
  return (
    <ScheduledTaskMenu
      variant="select"
      align={align}
      ariaLabel={ariaLabel}
      triggerId={id}
      triggerLabelledBy={`${labelId} ${valueId}`}
      disabled={disabled}
      triggerClassName={`settings-select ${size === 'sm' ? 'settings-select-sm' : ''} ${className}`}
      trigger={(
        <>
          <span id={labelId} className="sr-only">{ariaLabel}</span>
          <span id={valueId} className="settings-select-value">{current?.label ?? value}</span>
          <ChevronDown size={size === 'sm' ? 13 : 15} className="settings-select-chevron" aria-hidden="true" />
        </>
      )}
    >
      {(close) => options.map((option, index) => {
        const startsGroup = option.group !== undefined && option.group !== options[index - 1]?.group;
        const item = (
          <ScheduledTaskMenuItem
            label={option.label}
            description={option.description}
            disabled={option.disabled}
            selected={option.value === value}
            onSelect={() => {
              close();
              if (option.value !== value) onChange(option.value);
            }}
          />
        );
        if (!startsGroup) return <Fragment key={option.value}>{item}</Fragment>;
        return (
          <Fragment key={option.value}>
            {index > 0 && <ScheduledTaskMenuDivider />}
            <ScheduledTaskMenuLabel>{option.group}</ScheduledTaskMenuLabel>
            {item}
          </Fragment>
        );
      })}
    </ScheduledTaskMenu>
  );
}
