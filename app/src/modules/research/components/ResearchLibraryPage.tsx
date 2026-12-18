import { useMemo, useState, type ReactNode } from 'react';
import { ArrowUpRight, Globe, Search, SquarePen } from 'lucide-react';

import { useWorkspaceExperience } from '@/shared/context/WorkspaceExperienceContext';
import { useResearchLanguage } from '@/modules/research/hooks/useResearchLanguage';
import {
  localizeTemplate,
  RESEARCH_TEMPLATES,
  type ResearchTemplate,
  type ResearchTemplateCategory,
} from '@/modules/research/templates';
import '@/modules/research/research.css';

type CategoryFilter = 'all' | ResearchTemplateCategory;

/**
 * Standalone "Library" (库) page reached from the Research sidebar.
 * Displays all curated research templates and starts a new research draft from any of them.
 */
export function ResearchLibraryPage({ menuButton }: { menuButton: ReactNode }) {
  const t = useResearchLanguage();
  const isZh = t('zh', 'en') === 'zh';
  const experience = useWorkspaceExperience();
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [query, setQuery] = useState('');

  const categories: Array<{ id: CategoryFilter; label: string }> = [
    { id: 'all', label: t('全部', 'All') },
    { id: 'literature', label: t('文献与调研', 'Literature & Survey') },
    { id: 'data', label: t('数据与实验', 'Data & Experiments') },
    { id: 'writing', label: t('报告与设计', 'Reports & Design') },
  ];

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return RESEARCH_TEMPLATES.filter((template) => {
      if (category !== 'all' && template.category !== category) return false;
      if (!normalized) return true;
      const copy = localizeTemplate(template, isZh);
      return (
        copy.title.toLowerCase().includes(normalized)
        || copy.desc.toLowerCase().includes(normalized)
        || template.kicker.toLowerCase().includes(normalized)
      );
    });
  }, [category, isZh, query]);

  const handleUseTemplate = (template: ResearchTemplate) => {
    const copy = localizeTemplate(template, isZh);
    experience.startResearchWithDraft(copy.prompt, {
      webSearch: template.defaultWebSearch,
      templateId: template.id,
    });
  };

  return (
    <div className="rs rs-library-page">
      <header className="workspace-header">
        {menuButton}
        <div className="workspace-header-title">
          <span>{t('库', 'Library')}</span>
          <span className="workspace-header-project">· Research</span>
        </div>
        <div className="workspace-header-tools">
          <button
            type="button"
            className="rs-library-new-btn"
            onClick={() => experience.openHome('research')}
          >
            <SquarePen size={15} />
            <span>{t('新研究', 'New research')}</span>
          </button>
        </div>
      </header>

      <div className="rs-scroll">
        <div className="rs-library-inner">
          <div className="rs-library-intro">
            <h1>{t('研究模版库', 'Research Library')}</h1>
            <p>
              {t(
                '选择一个模版直接开始新研究，或按需要自由修改提示词与项目目录。',
                'Pick a template to start a new research session immediately, then adjust the prompt or project folder as needed.',
              )}
            </p>
          </div>

          <div className="rs-library-controls">
            <div className="rs-library-tabs" role="tablist" aria-label={t('模版分类', 'Template categories')}>
              {categories.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={category === item.id}
                  onClick={() => setCategory(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <label className="rs-library-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('筛选模版…', 'Filter templates…')}
                aria-label={t('筛选模版', 'Filter templates')}
              />
            </label>
          </div>

          {filtered.length === 0 ? (
            <div className="rs-library-empty">
              {t('没有找到匹配的模版，试试其他关键词。', 'No matching templates. Try a different keyword.')}
            </div>
          ) : (
            <div className="rs-library-grid">
              {filtered.map((template) => {
                const Icon = template.icon;
                const copy = localizeTemplate(template, isZh);
                return (
                  <button
                    key={template.id}
                    type="button"
                    className="rs-library-card"
                    onClick={() => handleUseTemplate(template)}
                  >
                    <div className="rs-library-card-head">
                      <span className="rs-library-card-icon">
                        <Icon size={18} />
                      </span>
                      <span className="rs-library-card-kicker">{template.kicker}</span>
                      <ArrowUpRight size={16} className="rs-library-card-arrow" aria-hidden="true" />
                    </div>
                    <strong className="rs-library-card-title">{copy.title}</strong>
                    <p className="rs-library-card-desc">{copy.desc}</p>
                    <div className="rs-library-card-meta">
                      <div className="rs-library-tags">
                        {template.defaultWebSearch ? (
                          <span className="rs-library-tag rs-library-tag-web">
                            <Globe size={12} aria-hidden="true" />
                            {t('默认联网', 'Web search on')}
                          </span>
                        ) : (
                          <span className="rs-library-tag">
                            {t('聚焦本地资料', 'Local sources')}
                          </span>
                        )}
                        <span className="rs-library-tag">
                          {t(`${template.steps.length} 个步骤`, `${template.steps.length} steps`)}
                        </span>
                      </div>
                      <span className="rs-library-use">{t('使用模版', 'Use template')}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
