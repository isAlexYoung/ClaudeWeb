import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { MotionSurface } from '@/shared/ui';
import PluginIcon from '@/modules/plugins/PluginIcon';
import PluginViewHost from '@/modules/plugins/contributions/PluginViewHost';
import { usePluginViews, type ResolvedPluginView } from '@/modules/plugins/contributions/usePluginContributions';
import type { PluginViewProps } from '@/shared/types';

const COLLAPSED_STORAGE_KEY = 'claudeweb:plugin-sections-collapsed';

function readCollapsed(): Record<string, boolean> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, boolean> : {};
  } catch {
    return {};
  }
}

function writeCollapsed(next: Record<string, boolean>): void {
  try { localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(next)); } catch { /* storage may be disabled */ }
}

type SectionSlot = 'inspector.section' | 'sidebar.section';

type Props<S extends SectionSlot> = {
  slot: S;
  props: PluginViewProps[S];
};

function SectionIcon({ view }: { view: ResolvedPluginView }) {
  if (!view.icon) return null;
  return <PluginIcon pluginName={view.plugin.name} iconFile={view.icon} className="h-3.5 w-3.5 shrink-0" />;
}

/**
 * Collapsible panels plugins add to the context inspector (`inspector.section`)
 * or the sidebar (`sidebar.section`). Each remembers whether it is open.
 */
export default function PluginContributionSections<S extends SectionSlot>({ slot, props }: Props<S>) {
  const views = usePluginViews(slot);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  if (views.length === 0) return null;

  const toggle = (key: string) => {
    setCollapsed((current) => {
      const next = { ...current, [key]: !current[key] };
      writeCollapsed(next);
      return next;
    });
  };

  return (
    <>
      {views.map((view) => {
        const key = `${view.plugin.name}:${view.id}`;
        const open = !collapsed[key];
        const body = (
          <PluginViewHost slot={slot} view={view} props={props} className="cw-plugin-section-body" />
        );
        if (slot === 'sidebar.section') {
          return (
            <section key={key} className="workspace-conversation-section" aria-label={view.label} data-cw-plugin-section={key}>
              <div className="workspace-recents-head">
                <button className="workspace-recents-toggle" aria-expanded={open} title={view.label} onClick={() => toggle(key)}>
                  <span className="inline-flex items-center gap-1.5"><SectionIcon view={view} />{view.label}</span>
                  <ChevronDown size={13} />
                </button>
              </div>
              <MotionSurface open={open} kind="disclosure">
                <div className="workspace-recents-list">{body}</div>
              </MotionSurface>
            </section>
          );
        }
        return (
          <div key={key} data-cw-plugin-section={key}>
            <button type="button" className="workspace-inspector-heading" onClick={() => toggle(key)} aria-expanded={open}>
              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <SectionIcon view={view} />
              <h2>{view.label}</h2>
            </button>
            <MotionSurface open={open} kind="disclosure">
              {body}
            </MotionSurface>
          </div>
        );
      })}
    </>
  );
}
