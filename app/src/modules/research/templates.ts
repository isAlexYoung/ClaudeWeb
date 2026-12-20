import {
  BookOpen,
  ChartSpline,
  Compass,
  FileChartColumn,
  FlaskConical,
  GitCompareArrows,
  type LucideIcon,
} from 'lucide-react';

import type { ResearchPlanStep } from '@/shared/types';

export type ResearchTemplateCategory = 'literature' | 'data' | 'writing';

export type ResearchTemplateStep = {
  id: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  promptZh: string;
  promptEn: string;
  expectedOutputs: readonly string[];
};

export type ResearchTemplate = {
  id: string;
  category: ResearchTemplateCategory;
  homeSummary?: { zh: string; en: string };
  kicker: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  promptZh: string;
  promptEn: string;
  defaultWebSearch: boolean;
  icon: LucideIcon;
  steps: readonly ResearchTemplateStep[];
};

export const RESEARCH_TEMPLATES: readonly ResearchTemplate[] = [
  {
    id: 'literature-review',
    category: 'literature',
    homeSummary: { zh: '对比文献中的方法与结论，找出研究空白。', en: 'Compare findings across papers and identify research gaps.' },
    kicker: 'RESEARCH',
    titleZh: '文献综述',
    titleEn: 'Literature review',
    descZh: '从文献检索到观点比对，系统梳理研究脉络、方法矩阵与研究空白',
    descEn: 'Compare papers across methods, findings, limitations and open gaps with a structured matrix.',
    promptZh:
      '请围绕以下主题做一份系统文献综述：\n\n研究主题：\n\n请先完成「检索与文献筛选」，梳理检索词、纳入排除标准与代表性文献清单，后续我们按步骤推进方法拆解、对比矩阵与综述撰写。',
    promptEn:
      'Write a systematic literature review on the following topic:\n\nTopic: \n\nStart with step 1 ("Scope & literature search") by defining query terms, inclusion criteria, and the candidate corpus before advancing to synthesis.',
    defaultWebSearch: true,
    icon: BookOpen,
    steps: [
      {
        id: 'scope-search',
        titleZh: '检索与文献筛选',
        titleEn: 'Scope & literature search',
        descZh: '界定研究问题、检索策略、纳入/排除标准，整理核心文献清单与来源',
        descEn: 'Define the research question, query terms, inclusion criteria, and curated corpus.',
        promptZh: '执行当前步骤「检索与文献筛选」：明确核心研究问题与检索范围，整理代表性文献清单（含作者、年份、发表出处与核心贡献），保存梳理笔记到工作区。',
        promptEn: 'Execute step "Scope & literature search": define inclusion criteria, compile the primary literature list with authors/years/venues, and save screening notes in the workspace.',
        expectedOutputs: ['literature-corpus.md'],
      },
      {
        id: 'method-extraction',
        titleZh: '文献精读与方法拆解',
        titleEn: 'Deep reading & methodology breakdown',
        descZh: '逐篇提取研究假设、实验数据、核心方法、关键结论与局限性',
        descEn: 'Extract hypotheses, datasets, methods, key results, and limitations from each study.',
        promptZh: '执行当前步骤「文献精读与方法拆解」：基于已筛选文献逐篇提炼研究方法、数据规模、实验设置与局限性，标注确切来源。',
        promptEn: 'Execute step "Deep reading & methodology breakdown": extract methods, datasets, key claims, and limitations per paper with explicit citations.',
        expectedOutputs: ['method-notes.md'],
      },
      {
        id: 'comparison-matrix',
        titleZh: '构建文献对比矩阵',
        titleEn: 'Literature comparison matrix',
        descZh: '按维度横向对比不同流派与代表工作，量化指标与适用条件',
        descEn: 'Compare competing approaches across shared criteria, benchmarks, and tradeoffs.',
        promptZh: '执行当前步骤「构建文献对比矩阵」：建立结构化对比表格，从方法范式、基准结果、优势与不足等维度进行横向对照，并输出到工作区文件。',
        promptEn: 'Execute step "Literature comparison matrix": build a structured comparison table across methods, benchmarks, strengths, and limitations and save it to the workspace.',
        expectedOutputs: ['comparison-matrix.md'],
      },
      {
        id: 'gap-synthesis',
        titleZh: '共识分歧与研究空白',
        titleEn: 'Consensus, debates & open gaps',
        descZh: '归纳学界共识、核心争议及尚未解决的研究切入点',
        descEn: 'Synthesize points of agreement, unresolved debates, and promising research gaps.',
        promptZh: '执行当前步骤「共识分歧与研究空白」：总结现有文献的共识、主要分歧原因以及值得进一步探索的 3–5 个具体研究空白。',
        promptEn: 'Execute step "Consensus, debates & open gaps": synthesize areas of agreement, sources of disagreement, and 3–5 concrete open research gaps.',
        expectedOutputs: ['research-gaps.md'],
      },
      {
        id: 'review-report',
        titleZh: '撰写综述报告与引用核验',
        titleEn: 'Draft review & verify citations',
        descZh: '整合前序成果撰写完整综述，逐条核对参考文献与出处一致性',
        descEn: 'Assemble the full literature review and verify every inline citation against source notes.',
        promptZh: '执行当前步骤「撰写综述报告与引用核验」：整合前序步骤输出撰写完整的系统文献综述报告，核查所有引用与对比表一致性后保存到工作区。',
        promptEn: 'Execute step "Draft review & verify citations": compile the full literature review report, cross-check every citation and table entry, and write the final report to the workspace.',
        expectedOutputs: ['literature-review.md'],
      },
    ],
  },
  {
    id: 'data-analysis',
    category: 'data',
    homeSummary: { zh: '检查数据质量，检验假设并绘制图表。', en: 'Check data quality, test hypotheses and plot the results.' },
    kicker: 'ANALYSIS',
    titleZh: '数据分析与可视化',
    titleEn: 'Data analysis',
    descZh: '审查数据质量、单位与异常值，编写可复现脚本完成统计检验与图表绘制',
    descEn: 'Audit tables, units and outliers, run reproducible statistical scripts and generate publication-ready charts.',
    promptZh:
      '请对当前项目或我上传的数据文件进行系统分析：\n\n分析目标：\n\n请先完成「数据盘点与质量审计」，检查字段、单位、缺失值与异常值，随后按步骤推进清洗、统计检验、图表绘制与报告撰写。',
    promptEn:
      'Run a rigorous data analysis on the files in this project or attached below:\n\nGoal: \n\nStart with step 1 ("Data inventory & quality audit") to inspect schema, units, missing values, and anomalies before running scripts and generating figures.',
    defaultWebSearch: false,
    icon: ChartSpline,
    steps: [
      {
        id: 'data-audit',
        titleZh: '数据盘点与质量审计',
        titleEn: 'Data inventory & quality audit',
        descZh: '检查数据文件结构、字段含义、单位量纲、缺失比例与异常样本',
        descEn: 'Audit file schemas, units, missingness, duplicates, and potential outliers.',
        promptZh: '执行当前步骤「数据盘点与质量审计」：扫描工作区数据文件，输出字段字典、样本量、单位检查、缺失值与异常值诊断摘要。',
        promptEn: 'Execute step "Data inventory & quality audit": inspect workspace datasets and summarize schema, sample sizes, units, missing values, and anomalies.',
        expectedOutputs: ['data-audit.md'],
      },
      {
        id: 'data-cleaning',
        titleZh: '数据清洗与特征整理',
        titleEn: 'Cleaning & feature preparation',
        descZh: '编写可复现清洗脚本，记录过滤口径与衍生变量计算公式',
        descEn: 'Write reproducible preprocessing scripts and document filtering rules and derived metrics.',
        promptZh: '执行当前步骤「数据清洗与特征整理」：编写并运行可复现的清洗与特征构造脚本，清晰记录处理规则及清洗前后样本量变化。',
        promptEn: 'Execute step "Cleaning & feature preparation": write and run reproducible cleaning scripts, logging every filter rule and row-count change.',
        expectedOutputs: ['scripts/clean_data.py'],
      },
      {
        id: 'statistical-modeling',
        titleZh: '统计分析与假设检验',
        titleEn: 'Statistical analysis & testing',
        descZh: '计算描述统计、分组比较、相关性或回归模型，检验显著性与稳健性',
        descEn: 'Compute summary statistics, hypothesis tests, or models and verify robustness.',
        promptZh: '执行当前步骤「统计分析与假设检验」：编写并执行分析脚本，输出关键统计量、置信区间与检验结果，明确区分相关关系与因果推断。',
        promptEn: 'Execute step "Statistical analysis & testing": run statistical scripts, report effect sizes, confidence intervals and p-values, and clearly separate correlation from causality.',
        expectedOutputs: ['scripts/analyze.py', 'analysis-results.md'],
      },
      {
        id: 'chart-generation',
        titleZh: '图表生成与视觉检查',
        titleEn: 'Visualization & figure check',
        descZh: '生成高清晰度、标注完整且单位准确的统计图表',
        descEn: 'Generate clear, accurately labeled charts with units, legends, and readable typography.',
        promptZh: '执行当前步骤「图表生成与视觉检查」：生成核心结果图表（含坐标轴单位、图例与数据来源标注），并复核图表数值与统计表一致。',
        promptEn: 'Execute step "Visualization & figure check": produce clear charts with units and legends and verify plotted values against computed tables.',
        expectedOutputs: ['figures/'],
      },
      {
        id: 'analysis-report',
        titleZh: '撰写分析报告与结论复核',
        titleEn: 'Final report & conclusion check',
        descZh: '汇总核心发现、方法说明、图表解读与数据局限性',
        descEn: 'Compile key findings, methodology, chart interpretations, and data caveats.',
        promptZh: '执行当前步骤「撰写分析报告与结论复核」：整合脚本结果与图表撰写完整数据分析报告，复核所有数字与单位一致性后保存到工作区。',
        promptEn: 'Execute step "Final report & conclusion check": synthesize scripts, tables, and charts into a complete analysis report and double-check all numbers and units.',
        expectedOutputs: ['analysis-report.md'],
      },
    ],
  },
  {
    id: 'source-report',
    category: 'writing',
    homeSummary: { zh: '整理项目文档与笔记，生成附有出处的报告。', en: 'Turn project files and notes into a report with citations.' },
    kicker: 'HANDOFF',
    titleZh: '已有资料生成报告',
    titleEn: 'Report from sources',
    descZh: '基于项目已有材料、文档或笔记继续推进，提炼可溯源的结构化报告',
    descEn: 'Continue from existing workspace materials and notes to synthesize a citation-backed report.',
    promptZh:
      '请基于当前项目目录或我提供的原始资料撰写一份研究报告：\n\n报告目标与读者：\n\n请先完成「盘点项目已有材料」，列出可用资料与缺口，随后按步骤提炼证据、撰写报告并核验出处。',
    promptEn:
      'Synthesize a structured research report grounded in the existing workspace files or uploaded materials:\n\nGoal & audience: \n\nStart with step 1 ("Inventory workspace materials") to list available sources and gaps before extracting evidence and drafting the report.',
    defaultWebSearch: false,
    icon: FileChartColumn,
    steps: [
      {
        id: 'source-inventory',
        titleZh: '盘点项目已有材料',
        titleEn: 'Inventory workspace materials',
        descZh: '扫描工作区现有文档、数据、笔记与历史草稿，识别信息缺口',
        descEn: 'Catalog workspace files, notes, and drafts and surface missing evidence.',
        promptZh: '执行当前步骤「盘点项目已有材料」：盘点当前工作区中所有相关文档与数据，概述每份资料的定位，并列出需要补充或确认的缺口。',
        promptEn: 'Execute step "Inventory workspace materials": list relevant files in the workspace, summarize what each covers, and highlight any evidence gaps.',
        expectedOutputs: ['source-inventory.md'],
      },
      {
        id: 'evidence-extraction',
        titleZh: '提炼核心证据与论点',
        titleEn: 'Extract evidence & outline',
        descZh: '区分客观事实、分析推断与待验证假设，拟定报告大纲',
        descEn: 'Separate verified observations from interpretation and draft a structured outline.',
        promptZh: '执行当前步骤「提炼核心证据与论点」：从现有资料提取关键事实与数据点并标注来源文件，给出结构化的报告大纲。',
        promptEn: 'Execute step "Extract evidence & outline": extract verifiable facts with source file references and draft the structured report outline.',
        expectedOutputs: ['report-outline.md'],
      },
      {
        id: 'draft-report',
        titleZh: '撰写结构化研究报告',
        titleEn: 'Draft structured report',
        descZh: '围绕目标读者撰写完整正文、执行摘要与建议行动项',
        descEn: 'Write the executive summary, body sections, and actionable recommendations.',
        promptZh: '执行当前步骤「撰写结构化研究报告」：依据大纲与证据清单撰写完整研究报告，在关键论断旁内联标注资料出处，并保存到工作区。',
        promptEn: 'Execute step "Draft structured report": draft the full report from the approved evidence and outline with inline source citations.',
        expectedOutputs: ['research-report.md'],
      },
      {
        id: 'citation-audit',
        titleZh: '引用溯源与局限复核',
        titleEn: 'Citation audit & limitations',
        descZh: '核对全部数据与引文出处，补充方法局限性与下一步建议',
        descEn: 'Audit every claim against source files and document caveats and next steps.',
        promptZh: '执行当前步骤「引用溯源与局限复核」：逐节检查报告中的数字与引文是否均有源文件支撑，补充局限性说明与后续行动建议。',
        promptEn: 'Execute step "Citation audit & limitations": verify every figure and citation against workspace files and finalize limitations and follow-up recommendations.',
        expectedOutputs: ['research-report.md'],
      },
    ],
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
      '请协助我复现并验证以下论文/方法：\n\n论文或方法说明：\n\n请先完成「拆解论文方法与公式」，整理数据流、算法伪代码与超参数清单，再逐步搭建代码与实验验证。',
    promptEn:
      'Help reproduce and verify the following paper or method in the active project:\n\nPaper / method: \n\nStart with step 1 ("Decompose methodology & equations") to map the pipeline, core equations, and hyperparameters before implementing baselines.',
    defaultWebSearch: true,
    icon: FlaskConical,
    steps: [
      {
        id: 'paper-spec',
        titleZh: '拆解论文方法与公式',
        titleEn: 'Decompose methodology & equations',
        descZh: '梳理输入输出、核心公式、超参数及原文评测指标定义',
        descEn: 'Map out data flow, equations, hyperparameters, and reported metrics.',
        promptZh: '执行当前步骤「拆解论文方法与公式」：提炼算法核心步骤、数学公式、超参数及原文基准指标，输出复现规格说明文档。',
        promptEn: 'Execute step "Decompose methodology & equations": document the algorithm, equations, hyperparameters, and target benchmark metrics.',
        expectedOutputs: ['repro-spec.md'],
      },
      {
        id: 'env-data',
        titleZh: '准备数据与实验环境',
        titleEn: 'Environment & data setup',
        descZh: '检查依赖库、固定随机种子并准备数据加载与预处理脚本',
        descEn: 'Verify runtime dependencies, pin random seeds, and prepare data loaders.',
        promptZh: '执行当前步骤「准备数据与实验环境」：检查当前环境依赖、准备数据加载与验证脚本，并记录可复现的环境配置。',
        promptEn: 'Execute step "Environment & data setup": verify dependencies, configure deterministic seeds, and prepare dataset loading/validation scripts.',
        expectedOutputs: ['scripts/prepare_data.py'],
      },
      {
        id: 'baseline-impl',
        titleZh: '实现基线模型与脚本',
        titleEn: 'Implement baseline & tests',
        descZh: '编写清晰的基线实现并运行快速单元测试/冒烟验证',
        descEn: 'Implement the baseline method cleanly and verify with unit or smoke tests.',
        promptZh: '执行当前步骤「实现基线模型与脚本」：在工作区实现核心算法与基线代码，并执行快速冒烟测试确认前向与评测链路正常。',
        promptEn: 'Execute step "Implement baseline & tests": implement the baseline code and run smoke/unit checks to confirm end-to-end execution.',
        expectedOutputs: ['src/', 'scripts/run_baseline.py'],
      },
      {
        id: 'main-experiment',
        titleZh: '运行主实验与指标记录',
        titleEn: 'Run main benchmark experiment',
        descZh: '执行主实验并结构化记录指标、耗时与日志',
        descEn: 'Run the main experiment and record structured metrics, runtime, and logs.',
        promptZh: '执行当前步骤「运行主实验与指标记录」：运行基线实验并记录完整评测指标，与原文报告结果进行对照。',
        promptEn: 'Execute step "Run main benchmark experiment": execute the baseline experiment, log structured metrics, and compare with paper benchmarks.',
        expectedOutputs: ['results/metrics.json'],
      },
      {
        id: 'ablation-analysis',
        titleZh: '消融实验与误差分析',
        titleEn: 'Ablation & error analysis',
        descZh: '分析关键模块影响及与原文指标偏差的根因',
        descEn: 'Run targeted ablations and diagnose any gap relative to reported numbers.',
        promptZh: '执行当前步骤「消融实验与误差分析」：开展关键变量或模块消融实验，分析差异原因与失败样例。',
        promptEn: 'Execute step "Ablation & error analysis": run focused ablations and analyze discrepancies or failure cases.',
        expectedOutputs: ['results/ablation.md'],
      },
      {
        id: 'repro-report',
        titleZh: '整理复现报告与运行说明',
        titleEn: 'Reproduction report & guide',
        descZh: '总结复现结论、命令清单与结果对比表',
        descEn: 'Summarize final findings, exact reproduction commands, and benchmark tables.',
        promptZh: '执行当前步骤「整理复现报告与运行说明」：整合所有指标表、误差分析与一键复现命令，输出最终复现报告。',
        promptEn: 'Execute step "Reproduction report & guide": write the final reproduction report including benchmark tables and runnable commands.',
        expectedOutputs: ['reproduction-report.md'],
      },
    ],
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
      '请针对以下技术方向做一次深度调研与选型对比：\n\n调研主题与约束条件：\n\n请先完成「明确调研范围与约束」，确定候选方案名单与评估维度，随后逐步展开架构调研、基准对比与落地建议。',
    promptEn:
      'Conduct a technical deep dive and architecture comparison:\n\nTopic & constraints: \n\nStart with step 1 ("Scope & evaluation criteria") to confirm candidate options and decision constraints before benchmarking and recommending a path.',
    defaultWebSearch: true,
    icon: GitCompareArrows,
    steps: [
      {
        id: 'survey-scope',
        titleZh: '明确调研范围与评估维度',
        titleEn: 'Scope & evaluation criteria',
        descZh: '界定业务约束、候选技术名单及关键评估指标权重',
        descEn: 'Clarify system constraints, candidate options, and decision criteria.',
        promptZh: '执行当前步骤「明确调研范围与评估维度」：梳理目标场景的硬约束、列出 3–5 个核心候选方案并明确对比维度。',
        promptEn: 'Execute step "Scope & evaluation criteria": define hard constraints, shortlist 3–5 candidates, and agree on evaluation dimensions.',
        expectedOutputs: ['survey-scope.md'],
      },
      {
        id: 'architecture-scan',
        titleZh: '候选方案原理与生态采集',
        titleEn: 'Architecture & ecosystem scan',
        descZh: '拆解各候选方案底层机制、许可证、社区活跃度与维护风险',
        descEn: 'Analyze architecture, licensing, ecosystem maturity, and maintenance health.',
        promptZh: '执行当前步骤「候选方案原理与生态采集」：逐一调研各候选方案的架构设计、依赖生态、协议许可与生产案例，标注出处。',
        promptEn: 'Execute step "Architecture & ecosystem scan": document each candidate architecture, licensing, ecosystem maturity, and production references.',
        expectedOutputs: ['candidate-profiles.md'],
      },
      {
        id: 'benchmark-tradeoffs',
        titleZh: '基准指标与成本权衡对比',
        titleEn: 'Benchmarks & cost tradeoffs',
        descZh: '建立多维度对比矩阵，比较性能、成本、开发效率与扩展性',
        descEn: 'Build a decision matrix across performance, cost, developer ergonomics, and scaling.',
        promptZh: '执行当前步骤「基准指标与成本权衡对比」：构建候选方案多维对比矩阵，量化性能、资源开销、学习曲线与迁移成本。',
        promptEn: 'Execute step "Benchmarks & cost tradeoffs": construct a weighted comparison matrix across latency, cost, ergonomics, and migration effort.',
        expectedOutputs: ['tradeoff-matrix.md'],
      },
      {
        id: 'recommendation-roadmap',
        titleZh: '选型结论与验证路线',
        titleEn: 'Recommendation & PoC roadmap',
        descZh: '给出首选/备选推荐方案、风险缓解措施及最小可行验证计划',
        descEn: 'Deliver a clear recommendation, fallback option, risk mitigations, and PoC steps.',
        promptZh: '执行当前步骤「选型结论与验证路线」：给出明确的推荐方案、备选边界条件、落地风险对策以及分阶段 PoC 验证清单。',
        promptEn: 'Execute step "Recommendation & PoC roadmap": deliver the final recommendation, risk mitigations, and an actionable PoC plan.',
        expectedOutputs: ['technical-survey.md'],
      },
    ],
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
      '请帮我设计一份严谨的研究计划与实验方案：\n\n研究问题与背景：\n\n请先完成「界定研究问题与核心假设」，明确可证伪假设与研究边界，随后逐步设计变量控制、评估指标与里程碑方案。',
    promptEn:
      'Design a rigorous research proposal and experimental plan:\n\nResearch question & context: \n\nStart with step 1 ("Research question & hypotheses") to establish falsifiable hypotheses and scope before detailing controls and milestones.',
    defaultWebSearch: true,
    icon: Compass,
    steps: [
      {
        id: 'hypotheses',
        titleZh: '界定研究问题与核心假设',
        titleEn: 'Research question & hypotheses',
        descZh: '提炼核心科学/工程问题、可证伪假设与预期贡献',
        descEn: 'Formulate core questions, falsifiable hypotheses, and expected contributions.',
        promptZh: '执行当前步骤「界定研究问题与核心假设」：明确核心研究问题、提出可检验的主假设与备择假设，并界定研究边界。',
        promptEn: 'Execute step "Research question & hypotheses": state the research question, falsifiable hypotheses, and scope boundaries.',
        expectedOutputs: ['hypotheses.md'],
      },
      {
        id: 'variables-controls',
        titleZh: '设计变量控制与对照方案',
        titleEn: 'Variables & control design',
        descZh: '明确自变量、因变量、控制变量与基线对照组设计',
        descEn: 'Define independent/dependent/control variables and experimental baselines.',
        promptZh: '执行当前步骤「设计变量控制与对照方案」：定义自变量、因变量、控制变量及对照组设置，确保实验可重复且无泄露。',
        promptEn: 'Execute step "Variables & control design": specify independent, dependent, and control variables plus baseline comparisons.',
        expectedOutputs: ['experimental-design.md'],
      },
      {
        id: 'metrics-data',
        titleZh: '样本数据与评估指标规划',
        titleEn: 'Data & evaluation metrics',
        descZh: '规划样本规模/数据集、主次指标与统计功效标准',
        descEn: 'Specify sample size or datasets, primary/secondary metrics, and statistical criteria.',
        promptZh: '执行当前步骤「样本数据与评估指标规划」：明确数据来源或样本量估算、主次评估指标定义及统计检验口径。',
        promptEn: 'Execute step "Data & evaluation metrics": specify data sources, sample sizing, primary/secondary metrics, and statistical thresholds.',
        expectedOutputs: ['evaluation-plan.md'],
      },
      {
        id: 'risks-milestones',
        titleZh: '混淆因素、风险预案与里程碑',
        titleEn: 'Risks, mitigations & milestones',
        descZh: '识别潜在偏差与失效风险，制定备选方案与分阶段时间表',
        descEn: 'Identify confounders, validity threats, fallback plans, and staged milestones.',
        promptZh: '执行当前步骤「混淆因素、风险预案与里程碑」：汇总内部/外部效度威胁、应对预案、资源清单与分阶段研究计划书。',
        promptEn: 'Execute step "Risks, mitigations & milestones": compile validity threats, contingency plans, and the final milestone research proposal.',
        expectedOutputs: ['research-proposal.md'],
      },
    ],
  },
];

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

export function buildPlanStepsFromTemplate(
  template: ResearchTemplate,
  isZh: boolean,
): ResearchPlanStep[] {
  return template.steps.map((step, index) => ({
    dependsOn: index ? [template.steps[index - 1].id] : [],
    id: step.id,
    title: isZh ? step.titleZh : step.titleEn,
    description: isZh ? step.descZh : step.descEn,
    prompt: isZh ? step.promptZh : step.promptEn,
    status: 'pending',
    expectedOutputs: [...step.expectedOutputs],
    outputs: [],
    summary: '',
    blockedReason: null,
    startedAt: null,
    completedAt: null,
    runCount: 0,
    stale: false,
  }));
}
