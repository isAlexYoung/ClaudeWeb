import {
  BookOpen,
  ChartSpline,
  Compass,
  FileChartColumn,
  FlaskConical,
  GitCompareArrows,
  type LucideIcon,
} from 'lucide-react';

import { RESEARCH_BLUEPRINTS, type ResearchBlueprint } from 'shared/research-templates.js';

export { buildPlanStepsFromTemplate } from 'shared/research-templates.js';
export type { ResearchTemplateCategory, ResearchTemplateStep } from 'shared/research-templates.js';
export type ResearchTemplate = ResearchBlueprint & { icon: LucideIcon };

const icons: Record<string, LucideIcon> = {
  'literature-review': BookOpen,
  'data-analysis': ChartSpline,
  'source-report': FileChartColumn,
  'paper-repro': FlaskConical,
  'tech-survey': GitCompareArrows,
  'study-design': Compass,
};
export const RESEARCH_TEMPLATES: readonly ResearchTemplate[] = RESEARCH_BLUEPRINTS.map(
  template => ({ ...template, icon: icons[template.id] }),
);

export function getResearchTemplateById(id: string | null | undefined): ResearchTemplate | null {
  if (!id) return null;
  return RESEARCH_TEMPLATES.find((template) => template.id === id) ?? null;
}

export function localizeTemplate(template: ResearchTemplate, isZh: boolean) {
  return {
    title: isZh ? template.titleZh : template.titleEn,
    desc: isZh ? template.descZh : template.descEn,
    prompt: isZh ? template.promptZh : template.promptEn,
  };
}
