import { memo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useMarkdownWorkspace } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { WorkspaceVisualPreview } from '@/modules/interactive-preview';
import OutputIcon from '@/modules/chat/transcript/OutputIcon';
import { usePaletteOps } from '@/modules/command-palette';
import type { ChatMessage } from '@/shared/types';

type TurnOutputsProps = {
  messages: readonly ChatMessage[];
  files: ReadonlySet<string>;
  root?: string;
  request?: string;
};

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'CreateFile']);
const REPORT = /\.(pdf|xlsx?|docx?|pptx?|html?|zip|csv|tsv|ods|odp|odt)$/i;
const INPUT = /(?:输入(?:文件|数据)?|原始(?:文件|数据|材料)?|读取|source|input|read)\s*[:：]?\s*(?:\[[^\]]*)?$/i;
const FORMATS = [
  [/pdf/i, /\.pdf$/i], [/excel|xlsx?|xsxl|电子表格/i, /\.xls[xm]?$/i],
  [/\bword\b|\bdocx?\b/i, /\.docx?$/i], [/pptx?|powerpoint/i, /\.pptx?$/i],
  [/csv/i, /\.csv$/i], [/markdown|\bmd\b/i, /\.(md|markdown)$/i],
  [/python\s*(?:脚本|script)|\.py\b/i, /\.(py|ipynb)$/i], [/zip|压缩包/i, /\.zip$/i],
] as const;

function selectOutputs({ messages, root, files, request }: TurnOutputsProps) {
  const verified = new Set<string>();
  const failed = new Set<string>();
  const reads = new Set<string>();
  const prefix = (root ?? '').replace(/\\/g, '/').replace(/\/+$/, '') + '/';
  const relative = (raw: string) => {
    let path = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (root && path.startsWith(prefix)) path = path.slice(prefix.length);
    if (!path || /[:\x00-\x1f]/.test(path)
      || path.split('/').some(part => !part || part.startsWith('.') || part === 'node_modules')) return '';
    return path;
  };
  const recordTool = (name: string | undefined, input: unknown, result?: { isError?: boolean } | null) => {
    if (!name || (name !== 'Read' && !WRITE_TOOLS.has(name))) return;
    let parsed = input;
    if (typeof input === 'string') {
      try { parsed = JSON.parse(input); } catch { return; }
    }
    if (!parsed || typeof parsed !== 'object') return;
    const data = parsed as Record<string, unknown>;
    const raw = data.file_path ?? data.path ?? data.notebook_path ?? data.target_file;
    if (typeof raw !== 'string') return;
    const path = relative(raw);
    if (!files.has(path)) return;
    if (name === 'Read') reads.add(path);
    else if (!result || result.isError) failed.add(path);
    else verified.add(path);
  };

  for (const message of messages) {
    if (message.isToolUse) recordTool(message.toolName, message.toolInput, message.toolResult);
    for (const entry of message.subagentActivity ?? []) {
      if (entry.kind === 'tool') recordTool(entry.toolName, entry.toolInput, entry.toolResult);
    }
  }

  // Scripts can produce files without a Write event. Resolve links, output markers
  // and paths in the reply only against the current project's actual file index.
  for (const message of messages) {
    if (message.type !== 'assistant' || message.isToolUse || message.isThinking) continue;
    const text = (message.content || message.displayText || '').replace(/```[\s\S]*?```/g, '');
    let directory = '';
    for (const match of text.matchAll(/^\[OUTPUT\][ \t]+([^\r\n]+)|\]\(<?([^<>\n)]+)>?\)|`([^`\n]+)`/gm)) {
      let raw = (match[1] || match[2] || match[3]).trim();
      if (match[2]) {
        try { raw = decodeURIComponent(raw); } catch { continue; }
      }
      if (match[3] && raw.endsWith('/')) {
        directory = relative(raw.slice(0, -1));
        continue;
      }
      if (!match[1] && INPUT.test(text.slice(Math.max(0, match.index - 120), match.index))) continue;
      if (!/\.[a-z0-9]{1,12}$/i.test(raw)) continue;
      const path = relative(raw);
      if (!path) continue;
      const nested = directory + '/' + path;
      const resolved = directory && !raw.startsWith('/') && files.has(nested) ? nested : path;
      if (files.has(resolved) && !failed.has(resolved) && (match[1] || !reads.has(resolved))) verified.add(resolved);
    }
  }
  const all = [...verified];
  const requested = FORMATS.filter(([pattern]) => pattern.test(request ?? ''));
  const matching = all.filter(path => requested.some(([, pattern]) => pattern.test(path)));
  const reports = all.filter(path => REPORT.test(path));
  const outputs = matching.length ? [...new Set([...matching, ...reports.filter(path => /\.html?$/i.test(path))])]
    : reports.length ? reports : all;
  return outputs.sort((a, b) => Number(/\.pdf$/i.test(b)) - Number(/\.pdf$/i.test(a)));
}

/** ChatMessagesPane shows verified files once below a completed Chat or Code reply. */
const TurnOutputs = memo(function TurnOutputs(props: TurnOutputsProps) {
  const { t } = useTranslation('chat');
  const { openFileInEditor, insertComposerText } = usePaletteOps();
  const workspace = useMarkdownWorkspace();
  if (!props.files.size) return null;
  const paths = selectOutputs(props);
  if (!paths.length) return null;
  const projectId = workspace.projectId;
  const revision = String(props.messages.at(-1)?.timestamp ?? '');
  return <div className="not-prose mt-3 min-w-0 space-y-3">
    <div className="flex min-w-0 flex-wrap gap-2">
    {paths.map((path, index) => {
      const name = path.split('/').pop() || path;
      const directory = path.slice(0, -name.length).replace(/\/$/, '');
      return <button key={path} type="button" title={path}
        aria-label={t('generatedFiles.open', { name })}
        className={`group flex min-w-0 max-w-full items-center gap-3 rounded-xl border border-border bg-card text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${index ? 'px-3 py-2' : 'w-full px-4 py-3'}`}
        onClick={() => openFileInEditor(path, null)}>
        <OutputIcon path={path} size={index ? 25 : 38} />
        <span className="min-w-0 flex-1">
          <strong className="block truncate text-sm font-medium text-foreground">{name}</strong>
          <small className="block truncate text-xs text-muted-foreground">{[name.split('.').pop()?.toUpperCase(), directory].filter(Boolean).join(' · ')}</small>
        </span>
        {!index && <ArrowUpRight size={18} className="shrink-0 text-muted-foreground group-hover:text-foreground" />}
      </button>;
    })}
    </div>
    {projectId && workspace.active !== false && paths.filter(path => /\.(html?|svg)$/i.test(path)).map(path =>
      <WorkspaceVisualPreview key={path} projectId={projectId} path={path} revision={revision} onFollowUp={insertComposerText} />)}
  </div>;
}, (a, b) => a.files === b.files && a.root === b.root && a.request === b.request
  && a.messages.length === b.messages.length && a.messages.every((message, i) => message === b.messages[i]));

export default TurnOutputs;
