import { ArrowRight, ArrowUpRight } from 'lucide-react';

import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
import { RESEARCH_TEMPLATES, type ResearchTemplate } from '@/modules/research/templates';
import '@/modules/research/research.css';

function TemplateSketch({ category }: { category: ResearchTemplate['category'] }) {
  return (
    <svg className="rs-start-sketch" viewBox="0 0 140 72" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
      {category === 'literature' && (
        <g>
          <path d="M12 36 37 14 64 37 37 58 12 36 64 37 98 13 128 30 99 58 64 37" opacity=".55" />
          <path d="M37 14 98 13 99 58 37 58Z" strokeDasharray="2 5" opacity=".45" />
          <g fill="currentColor">
            <circle cx="12" cy="36" r="3" /><circle cx="37" cy="14" r="4" />
            <circle cx="37" cy="58" r="2" /><circle cx="64" cy="37" r="5" />
            <circle cx="98" cy="13" r="2" /><circle cx="128" cy="30" r="4" />
            <circle cx="99" cy="58" r="3" />
          </g>
          <circle cx="64" cy="37" r="11" />
        </g>
      )}
      {category === 'data' && (
        <g>
          <path d="M8 62H132M8 9V62" opacity=".4" />
          <path d="M14 54C44 55 42 24 69 32S98 48 130 10V62H14Z" fill="currentColor" fillOpacity=".12" stroke="none" />
          <path d="M14 54C44 55 42 24 69 32S98 48 130 10" strokeWidth="2" />
          <path d="M18 46h.1M33 54h.1M38 39h.1M51 41h.1M58 23h.1M73 39h.1M86 31h.1M99 46h.1M112 23h.1M128 24h.1"
            strokeWidth="4" />
        </g>
      )}
      {category === 'writing' && (
        <g>
          <path d="M41 18 24 23 36 62 48 59M99 18 116 23 104 62 92 59" opacity=".55" />
          <path d="M47 6H82L93 17V66H47Z" fill="currentColor" fillOpacity=".09" />
          <path d="M82 6V17H93M56 19H69M56 28H84M56 34H77M56 55H84" />
          <path d="M59 51V46M66 51V42M73 51V48M80 51V40" strokeWidth="3" />
        </g>
      )}
    </svg>
  );
}

type ResearchHomeTemplatesProps = {
  onSelectTemplate: (template: ResearchTemplate) => void;
  onOpenLibrary: () => void;
};

/** Used by project-workspace to start a Research draft or browse the full library. */
export function ResearchHomeTemplates({ onSelectTemplate, onOpenLibrary }: ResearchHomeTemplatesProps) {
  const t = useResearchLanguage();

  return (
    <section className="rs-home-templates" aria-label={t('研究模版', 'Research templates')}>
      <div className="rs-start-grid">
        {RESEARCH_TEMPLATES.map((template) => {
          const { homeSummary, icon: Icon } = template;
          if (!homeSummary) return null;
          const title = t(template.titleZh, template.titleEn);
          return (
            <button key={template.id} type="button" className="rs-start-card" data-category={template.category}
              onClick={() => onSelectTemplate(template)}>
              <TemplateSketch category={template.category} />
              <Icon className="rs-start-icon" size={18} aria-hidden="true" />
              <strong>{title}</strong>
              <span>{t(homeSummary.zh, homeSummary.en)}</span>
              <ArrowUpRight className="rs-start-arrow" size={16} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <button type="button" className="rs-library-link" onClick={onOpenLibrary}>
        {t('在库中查看全部模版', 'Browse all templates in Library')}
        <ArrowRight size={14} aria-hidden="true" />
      </button>
    </section>
  );
}
