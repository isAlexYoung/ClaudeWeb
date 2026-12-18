import { ArrowRight } from 'lucide-react';

import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
import { localizeTemplate, RESEARCH_TEMPLATES, type ResearchTemplate } from '@/modules/research/templates';
import '@/modules/research/research.css';

function MicroscopeArt() {
  return (
    <svg aria-hidden="true" className="rs-bento-art rs-art-microscope" viewBox="0 0 210 190" fill="none">
      <g stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
        {/* Decorative sparkles */}
        <path d="M52 38v8M48 42h8" opacity="0.55" />
        <path d="M168 92v8M164 96h8" opacity="0.5" />
        <path d="M174 146v6M171 149h6" opacity="0.4" />
        {/* Petridish / sample circle */}
        <circle cx="38" cy="108" r="21" opacity="0.45" />
        <circle cx="38" cy="108" r="16" opacity="0.28" strokeDasharray="3 3" />
        <circle cx="33" cy="104" r="3" opacity="0.55" />
        <circle cx="44" cy="111" r="2.2" opacity="0.5" />
        <circle cx="39" cy="116" r="1.5" opacity="0.45" />
        {/* Microscope eyepiece & body tube */}
        <path d="M98 22l22 12-4 7-22-12z" />
        <path d="M94 31l20 11-26 48-20-11z" />
        <path d="M72 80l14 8-3 6-14-8z" />
        <path d="M73 88l8 4-3 8-8-4z" />
        {/* Arm & focus knob */}
        <path d="M107 52c24 8 36 32 32 62-2 15-8 26-16 34" strokeWidth="1.5" />
        <path d="M101 63c16 6 24 23 22 46-1 13-6 23-13 31" opacity="0.65" />
        <circle cx="117" cy="96" r="11" />
        <circle cx="117" cy="96" r="5" />
        {/* Stage & clips */}
        <path d="M62 118h54v6H62z" />
        <path d="M74 114h18" opacity="0.7" />
        <path d="M84 124v12" opacity="0.5" />
        <path d="M74 138c8 5 18 5 26 0" opacity="0.65" />
        {/* Base */}
        <path d="M54 156h94l6 14H48z" />
        <path d="M60 163h82" opacity="0.45" />
        <path d="M52 170h98" strokeWidth="1.6" />
      </g>
    </svg>
  );
}

function CompassArt() {
  return (
    <svg aria-hidden="true" className="rs-bento-art rs-art-compass" viewBox="0 0 156 126" fill="none">
      <g stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 96c14-12 24 4 40-8" strokeDasharray="3 4" opacity="0.45" />
        <path d="M128 24v6M125 27h6" opacity="0.55" />
        <path d="M140 88v6M137 91h6" opacity="0.45" />
        <circle cx="92" cy="64" r="36" opacity="0.85" />
        <circle cx="92" cy="64" r="29" opacity="0.45" />
        <circle cx="92" cy="64" r="22" strokeDasharray="2 3" opacity="0.35" />
        {/* Cardinal ticks */}
        <path d="M92 28v5M92 95v5M56 64h5M123 64h5" />
        {/* Compass star */}
        <path d="M92 40l6 18 18 6-18 6-6 18-6-18-18-6 18-6z" opacity="0.9" />
        <circle cx="92" cy="64" r="3.5" fill="currentColor" opacity="0.65" />
        {/* Top ring */}
        <path d="M86 27c0-4 3-7 6-7s6 3 6 7" />
      </g>
    </svg>
  );
}

function HandoffArt() {
  return (
    <svg aria-hidden="true" className="rs-bento-art rs-art-handoff" viewBox="0 0 164 122" fill="none">
      <g stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
        <path d="M74 28c10-8 22-8 32-2" strokeDasharray="3 3" opacity="0.5" />
        {/* Left folder / archive tray */}
        <path d="M22 68h46l8 12v24H14V80z" opacity="0.85" />
        <path d="M22 68l6-12h24l5 12" opacity="0.6" />
        <path d="M14 80h62" opacity="0.5" />
        <path d="M36 90h18" opacity="0.7" />
        {/* Right document window */}
        <rect x="86" y="34" width="62" height="70" rx="5" />
        <path d="M86 46h62" opacity="0.5" />
        <circle cx="94" cy="40" r="1.5" fill="currentColor" opacity="0.6" />
        <circle cx="101" cy="40" r="1.5" fill="currentColor" opacity="0.6" />
        <circle cx="108" cy="40" r="1.5" fill="currentColor" opacity="0.6" />
        <rect x="95" y="54" width="20" height="16" rx="2" opacity="0.55" />
        <path d="M121 57h18M121 63h14M121 69h16M95 80h44M95 87h34M95 94h24" opacity="0.6" />
      </g>
    </svg>
  );
}

type ResearchHomeTemplatesProps = {
  onSelectTemplate: (template: ResearchTemplate) => void;
  onOpenLibrary: () => void;
};

/**
 * Middle showcase on the "New research" landing screen, modeled after the
 * asymmetric card layout (one featured primary card + two stacked secondary cards).
 */
export function ResearchHomeTemplates({ onSelectTemplate, onOpenLibrary }: ResearchHomeTemplatesProps) {
  const t = useResearchLanguage();
  const isZh = t('zh', 'en') === 'zh';
  const primary = RESEARCH_TEMPLATES.find((item) => item.featuredSlot === 'primary') ?? RESEARCH_TEMPLATES[0];
  const secondaryTop = RESEARCH_TEMPLATES.find((item) => item.featuredSlot === 'secondary-top') ?? RESEARCH_TEMPLATES[1];
  const secondaryBottom = RESEARCH_TEMPLATES.find((item) => item.featuredSlot === 'secondary-bottom') ?? RESEARCH_TEMPLATES[2];

  const renderCard = (
    template: ResearchTemplate,
    slotClass: string,
    art: React.ReactNode,
  ) => {
    const copy = localizeTemplate(template, isZh);
    return (
      <button
        key={template.id}
        type="button"
        className={`rs-bento-card ${slotClass}`}
        onClick={() => onSelectTemplate(template)}
      >
        <div className="rs-bento-copy">
          <div className="rs-bento-heading">
            <strong>{copy.title}</strong>
            <span>{template.kicker}</span>
          </div>
          <p>{copy.desc}</p>
        </div>
        {art}
      </button>
    );
  };

  return (
    <section className="rs-home-templates" aria-label={t('研究模版', 'Research templates')}>
      <div className="rs-bento-grid">
        {renderCard(primary, 'rs-bento-primary', <MicroscopeArt />)}
        <div className="rs-bento-stack">
          {renderCard(secondaryTop, 'rs-bento-secondary', <CompassArt />)}
          {renderCard(secondaryBottom, 'rs-bento-secondary', <HandoffArt />)}
        </div>
      </div>
      <div className="rs-home-templates-footer">
        <button type="button" className="rs-library-link" onClick={onOpenLibrary}>
          {t('在库中查看全部模版', 'Browse all templates in Library')}
          <ArrowRight size={14} />
        </button>
      </div>
    </section>
  );
}
