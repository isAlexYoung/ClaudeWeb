import {
  BookOpen,
  ChartSpline,
  Compass,
  FileChartColumn,
  FlaskConical,
  GitCompareArrows,
  type LucideIcon,
} from 'lucide-react';

export type ResearchTemplateCategory = 'literature' | 'data' | 'writing';

export type ResearchTemplate = {
  id: string;
  category: ResearchTemplateCategory;
  featuredSlot?: 'primary' | 'secondary-top' | 'secondary-bottom';
  kicker: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  promptZh: string;
  promptEn: string;
  defaultWebSearch: boolean;
  icon: LucideIcon;
};

export const RESEARCH_TEMPLATES: readonly ResearchTemplate[] = [
  {
    id: 'literature-review',
    category: 'literature',
    featuredSlot: 'primary',
    kicker: 'RESEARCH',
    titleZh: '文献综述',
    titleEn: 'Literature review',
    descZh: '从文献检索到观点比对，系统梳理研究脉络、方法矩阵与研究空白',
    descEn: 'Compare papers across methods, findings, limitations and open gaps with a structured matrix.',
    promptZh:
      '请围绕以下主题做一份系统文献综述：\n\n研究主题：\n\n请先拆分研究步骤，再梳理关键文献的研究问题、方法、核心结论与局限，输出文献对比矩阵、共识与分歧点，以及后续值得深入的研究空白，所有引用请标明来源。',
    promptEn:
      'Write a systematic literature review on the following topic:\n\nTopic: \n\nBreak the work into clear steps first, then compare key papers by research question, methodology, findings, and limitations. Include a literature comparison matrix, points of consensus/disagreement, open research gaps, and explicit citations.',
    defaultWebSearch: true,
    icon: BookOpen,
  },
  {
    id: 'data-analysis',
    category: 'data',
    featuredSlot: 'secondary-top',
    kicker: 'ANALYSIS',
    titleZh: '数据分析与可视化',
    titleEn: 'Data analysis',
    descZh: '审查数据质量、单位与异常值，编写可复现脚本完成统计检验与图表绘制',
    descEn: 'Audit tables, units and outliers, run reproducible statistical scripts and generate publication-ready charts.',
    promptZh:
      '请对当前项目或我上传的数据文件进行系统分析：\n\n分析目标：\n\n请先制定分析步骤，检查字段含义、单位、缺失值与异常值，编写可复现的分析脚本计算核心统计指标与检验结果，生成清晰图表并区分相关性与因果推断。',
    promptEn:
      'Run a rigorous data analysis on the files in this project or attached below:\n\nGoal: \n\nPlan your steps first, audit schema, units, missing values, and outliers, write reproducible analysis scripts, generate clear charts, and distinguish correlation from causal claims.',
    defaultWebSearch: false,
    icon: ChartSpline,
  },
  {
    id: 'source-report',
    category: 'writing',
    featuredSlot: 'secondary-bottom',
    kicker: 'HANDOFF',
    titleZh: '已有资料生成报告',
    titleEn: 'Report from sources',
    descZh: '基于项目已有材料、文档或笔记继续推进，提炼可溯源的结构化报告',
    descEn: 'Continue from existing workspace materials and notes to synthesize a citation-backed report.',
    promptZh:
      '请基于当前项目目录或我提供的原始资料撰写一份研究报告：\n\n报告目标与读者：\n\n请先列出执行步骤并盘点现有资料，区分客观证据、推断与待核实问题，在关键结论旁标注出处，并给出局限与下一步建议。',
    promptEn:
      'Synthesize a structured research report grounded in the existing workspace files or uploaded materials:\n\nGoal & audience: \n\nOutline your steps, inventory the source materials, separate verified observations from interpretation and open questions, cite sources inline, and note limitations.',
    defaultWebSearch: false,
    icon: FileChartColumn,
  },
  {
    id: 'paper-repro',
    category: 'data',
    kicker: 'REPRODUCE',
    titleZh: '论文复现与实验验证',
    titleEn: 'Paper reproduction',
    descZh: '拆解论文算法与实验配置，在工作区搭建代码、复现基线并记录消融结果',
    descEn: 'Break down paper methodology, implement reproducible baselines in the project, and log ablation metrics.',
    promptZh:
      '请协助我复现并验证以下论文/方法：\n\n论文或方法说明：\n\n请先拆解实施步骤，梳理数据流、核心公式与超参数，在当前项目目录中构建清晰可运行的复现脚本与验证用例，并汇总实测结果与原文指标的差异分析。',
    promptEn:
      'Help reproduce and verify the following paper or method in the active project:\n\nPaper / method: \n\nBreak the work into clear steps, map out the data pipeline, core equations and hyperparameters, build clean runnable reproduction scripts, and compare measured results against reported benchmarks.',
    defaultWebSearch: true,
    icon: FlaskConical,
  },
  {
    id: 'tech-survey',
    category: 'literature',
    kicker: 'SURVEY',
    titleZh: '技术与方案深度调研',
    titleEn: 'Technical deep dive',
    descZh: '横向对比候选框架、模型或架构的性能基准、生态成熟度与落地权衡',
    descEn: 'Benchmark competing architectures, models, or frameworks on performance, tradeoffs, and adoption readiness.',
    promptZh:
      '请针对以下技术方向做一次深度调研与选型对比：\n\n调研主题与约束条件：\n\n请先规划调研步骤，从原理架构、关键基准、成本与维护风险等维度建立对比表，结合实际场景给出推荐方案与验证路线。',
    promptEn:
      'Conduct a technical deep dive and architecture comparison:\n\nTopic & constraints: \n\nPlan the research steps first, compare candidate solutions across architecture, benchmarks, cost, and operational tradeoffs, and recommend an actionable path.',
    defaultWebSearch: true,
    icon: GitCompareArrows,
  },
  {
    id: 'study-design',
    category: 'writing',
    kicker: 'DESIGN',
    titleZh: '研究计划与实验设计',
    titleEn: 'Research design',
    descZh: '围绕核心问题构建可检验假设、对照组方案、评估指标与风险预案',
    descEn: 'Formulate testable hypotheses, experimental controls, evaluation metrics, and milestone plans.',
    promptZh:
      '请帮我设计一份严谨的研究计划与实验方案：\n\n研究问题与背景：\n\n请先列出设计步骤，明确核心假设、自变量/因变量与控制变量、样本或数据需求、评估指标、潜在混淆因素与分阶段里程碑。',
    promptEn:
      'Design a rigorous research proposal and experimental plan:\n\nResearch question & context: \n\nPlan your steps first, define falsifiable hypotheses, independent/dependent/control variables, data requirements, evaluation metrics, confounding risks, and staged milestones.',
    defaultWebSearch: true,
    icon: Compass,
  },
];

export function localizeTemplate(template: ResearchTemplate, isZh: boolean) {
  return {
    title: isZh ? template.titleZh : template.titleEn,
    desc: isZh ? template.descZh : template.descEn,
    prompt: isZh ? template.promptZh : template.promptEn,
  };
}
