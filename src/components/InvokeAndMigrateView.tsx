import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Highlighter,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import { BLUEPRINT_LIMITS, CATEGORY_META } from '../types/archive';
import type { ImportOptions, ImportPreview } from '../lib/repository';
import {
  buildHighlightedExport,
  buildWordDocument,
  formatAnnualReviewNarrative,
  formatArchiveMarkdownBook,
  formatBibTeX,
  formatCSV,
  formatGBT7714,
  formatPortableJSON,
  formatResumeMarkdown,
  formatSelfHostSQL,
  splitHighlightSegments,
  triggerTextDownload,
  type CitationNumbering,
  type CitationOrder,
  type ExportOptions,
  type HighlightTarget,
} from '../lib/textExporter';
import { bibtexToExternalLedger, looksLikeBibTeX } from '../lib/bibtexImport';
import { csvToExternalLedger, looksLikeCSV } from '../lib/csvImport';
import { isCollectiveHonor, isEffectiveLead } from '../lib/validation';
import { ComboSelect } from './ComboSelect';

export type WorkbenchTab = 'invoke' | 'api' | 'migrate';
type CitationFormat = 'gbt7714' | 'resume' | 'narrative' | 'bibtex';
type DetectedImportFormat = 'json' | 'bibtex' | 'csv' | 'unknown';

interface InvokeAndMigrateViewProps {
  initialSubTab?: WorkbenchTab;
  preselectedIds?: string[] | null;
  onClearPreselected?: () => void;
}

const API_ENDPOINTS = [
  { method: 'GET', path: '/api/v1/openapi.json', note: 'OpenAPI 3.1 规范' },
  { method: 'GET', path: '/api/v1/achievements', note: '查询成果列表' },
  { method: 'POST', path: '/api/v1/achievements', note: '新增成果（默认 create_members: false，未匹配作者记为外部作者）' },
  { method: 'PUT', path: '/api/v1/achievements/:id', note: '更新成果（支持 expectedUpdatedAt 乐观锁）' },
  { method: 'DELETE', path: '/api/v1/achievements/:id', note: '移入回收站' },
  { method: 'POST', path: '/api/v1/achievements/:id/restore', note: '从回收站恢复成果' },
  { method: 'POST', path: '/api/v1/achievements/bulk', note: '批量更新或移入回收站' },
  { method: 'GET', path: '/api/v1/trash', note: '查看回收站条目（DELETE 可彻底清理）' },
  { method: 'POST', path: '/api/v1/attachments/upload', note: '上传证明材料' },
  { method: 'GET', path: '/api/v1/attachments/:attId/file', note: '预览或下载证明材料' },
  { method: 'POST', path: '/api/v1/attachments/bundle', note: '批量打包下载证明材料 (.zip)' },
  { method: 'GET', path: '/api/v1/stats', note: '统计汇总（外部作者不计入统计）' },
  { method: 'GET', path: '/api/v1/invoke', note: '调取格式化文本' },
  { method: 'GET', path: '/api/v1/members', note: '查询成员名录（含别名 aliases）' },
  { method: 'POST', path: '/api/v1/members/:id/merge', note: '合并重复成员（原姓名转为别名）' },
  { method: 'POST', path: '/api/v1/import', note: '预览（dryRun: true）或导入 JSON' },
  { method: 'GET', path: '/api/v1/export', note: '导出备份与迁移包' },
  { method: 'GET', path: '/api/v1/backups', note: '查看服务端自动备份（POST 创建备份）' },
  { method: 'GET', path: '/api/v1/events', note: 'SSE 实时变更推送' },
];

const FORMAT_BADGE_META: Record<DetectedImportFormat, { label: string; cls: string }> = {
  json: { label: 'JSON', cls: 'bg-[#EEF2F6] text-[#1E3A5F] border-[#CBD5E1]' },
  bibtex: { label: 'BibTeX', cls: 'bg-[#F3EFE6] text-[#8C6239] border-[#E2D6C3]' },
  csv: { label: 'CSV', cls: 'bg-[#ECF4F0] text-[#1F4E3D] border-[#C6DFD3]' },
  unknown: { label: '未识别格式', cls: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]' },
};

function detectImportFormat(rawText: string, filename = ''): DetectedImportFormat {
  const trimmed = (rawText || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) return 'unknown';

  const ext = filename.toLowerCase().split('.').pop() || '';
  if (ext === 'json') return 'json';
  if (ext === 'bib' || ext === 'bibtex') return 'bibtex';
  if (ext === 'csv') return 'csv';

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
  if (looksLikeBibTeX(trimmed)) return 'bibtex';
  if (looksLikeCSV(trimmed)) return 'csv';

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') return 'json';
  } catch {
    // not JSON
  }
  return 'unknown';
}

interface PreparedImport {
  format: DetectedImportFormat;
  jsonText: string;
  warnings: string[];
  skipped: number;
  parsedCount: number | null;
}

function prepareImportPayload(rawText: string, filename = ''): PreparedImport | { error: string; format: DetectedImportFormat; warnings: string[] } {
  const format = detectImportFormat(rawText, filename);
  if (format === 'unknown') {
    return {
      format,
      error: '无法识别导入内容格式，请上传或粘贴有效的 JSON、BibTeX (.bib) 或 CSV 文本。',
      warnings: [],
    };
  }
  if (format === 'json') {
    return {
      format: 'json',
      jsonText: rawText.replace(/^\uFEFF/, '').trim(),
      warnings: [],
      skipped: 0,
      parsedCount: null,
    };
  }
  if (format === 'bibtex') {
    const res = bibtexToExternalLedger(rawText, filename);
    if (res.count === 0) {
      return {
        format: 'bibtex',
        error: res.warnings[0] || '未解析出有效的 BibTeX 条目。',
        warnings: res.warnings,
      };
    }
    return {
      format: 'bibtex',
      jsonText: JSON.stringify(res.payload),
      warnings: res.warnings,
      skipped: res.skipped,
      parsedCount: res.count,
    };
  }
  const res = csvToExternalLedger(rawText, filename);
  if (res.count === 0) {
    return {
      format: 'csv',
      error: res.warnings[0] || '未解析出有效的 CSV 数据行。',
      warnings: res.warnings,
    };
  }
  return {
    format: 'csv',
    jsonText: JSON.stringify(res.payload),
    warnings: res.warnings,
    skipped: res.skipped,
    parsedCount: res.count,
  };
}

export function InvokeAndMigrateView({
  initialSubTab = 'invoke',
  preselectedIds,
  onClearPreselected,
}: InvokeAndMigrateViewProps) {
  const {
    workspace,
    members,
    achievements,
    visibleAchievements,
    activeMember,
    previewImport,
    commitImport,
    pushToast,
    syncing,
  } = useArchive();

  const [subTab, setSubTab] = useState<WorkbenchTab>(initialSubTab);
  const [format, setFormat] = useState<CitationFormat>('gbt7714');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [listQuery, setListQuery] = useState('');
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false);

  // Export options (GB/T 7714 & Resume)
  const [authorLimit, setAuthorLimit] = useState<number>(3);
  const [numbering, setNumbering] = useState<CitationNumbering>('continuous');
  const [order, setOrder] = useState<CitationOrder>('date_desc');

  // Name emphasis & Word rich-text copy state
  const [boldNameEnabled, setBoldNameEnabled] = useState(Boolean(activeMember));
  const [highlightNameInput, setHighlightNameInput] = useState(activeMember?.name || '');
  const [copiedMode, setCopiedMode] = useState<'plain' | 'rich' | null>(null);

  // Migration / SQL / 3-step Import state
  const [sqlDialect, setSqlDialect] = useState<'postgresql' | 'sqlite'>('postgresql');
  const [showSqlPreview, setShowSqlPreview] = useState(false);
  const [importRawText, setImportRawText] = useState('');
  const [importSourceName, setImportSourceName] = useState('');
  const [preparedJsonText, setPreparedJsonText] = useState('');
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseStats, setParseStats] = useState<{ count: number; skipped: number } | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [renameWorkspace, setRenameWorkspace] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Selection persistence refs (avoid resetting on live SSE refresh)
  const hasInitializedSelectionRef = useRef(false);
  const prevPerspectiveIdRef = useRef<string>(activeMember?.id || 'all');
  const prevPreselectedRef = useRef<string[] | null | undefined>(preselectedIds);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (activeMember) {
      setHighlightNameInput(activeMember.name);
      setBoldNameEnabled(true);
    } else {
      setHighlightNameInput('');
      setBoldNameEnabled(false);
    }
  }, [activeMember?.id]);

  // Fixed selection reset logic: only reset on perspective or preselectedIds change,
  // or on first data arrival; on subsequent live refreshes only prune removed IDs.
  useEffect(() => {
    const currentPerspectiveId = activeMember?.id || 'all';
    const perspectiveChanged = currentPerspectiveId !== prevPerspectiveIdRef.current;
    const preselectedChanged = preselectedIds !== prevPreselectedRef.current;
    prevPerspectiveIdRef.current = currentPerspectiveId;
    prevPreselectedRef.current = preselectedIds;

    if (preselectedChanged && preselectedIds && preselectedIds.length > 0) {
      const preSet = new Set(preselectedIds);
      const matched = visibleAchievements.filter((a) => preSet.has(a.id)).map((a) => a.id);
      setSelectedIds(matched.length > 0 ? matched : visibleAchievements.map((a) => a.id));
      hasInitializedSelectionRef.current = visibleAchievements.length > 0;
      return;
    }

    if (perspectiveChanged || (preselectedChanged && (!preselectedIds || preselectedIds.length === 0))) {
      setSelectedIds(visibleAchievements.map((a) => a.id));
      hasInitializedSelectionRef.current = visibleAchievements.length > 0;
      return;
    }

    if (!hasInitializedSelectionRef.current) {
      if (visibleAchievements.length > 0) {
        if (preselectedIds && preselectedIds.length > 0) {
          const preSet = new Set(preselectedIds);
          const matched = visibleAchievements.filter((a) => preSet.has(a.id)).map((a) => a.id);
          setSelectedIds(matched.length > 0 ? matched : visibleAchievements.map((a) => a.id));
        } else {
          setSelectedIds(visibleAchievements.map((a) => a.id));
        }
        hasInitializedSelectionRef.current = true;
      }
      return;
    }

    // Live refresh / edit: keep user's manual selection, only prune IDs that no longer exist
    const validSet = new Set(visibleAchievements.map((a) => a.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => validSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [visibleAchievements, activeMember?.id, preselectedIds]);

  const filteredList = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    if (!q) return visibleAchievements;
    return visibleAchievements.filter((a) => {
      const hay = [
        a.title,
        a.organization,
        a.code,
        a.date,
        a.level,
        a.status,
        CATEGORY_META[a.category].label,
        ...a.contributors.map((c) => c.name),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [visibleAchievements, listQuery]);

  const selectedAchievements = useMemo(() => {
    const idSet = new Set(selectedIds);
    return visibleAchievements.filter((a) => idSet.has(a.id));
  }, [visibleAchievements, selectedIds]);

  const exportOptions: ExportOptions = useMemo(
    () => ({ authorLimit, numbering, order }),
    [authorLimit, numbering, order]
  );

  const renderedOutput = useMemo(() => {
    switch (format) {
      case 'gbt7714':
        return formatGBT7714(selectedAchievements, activeMember?.id || null, exportOptions);
      case 'resume':
        return formatResumeMarkdown(selectedAchievements, activeMember, exportOptions);
      case 'narrative':
        return formatAnnualReviewNarrative(selectedAchievements, activeMember);
      case 'bibtex':
        return formatBibTeX(selectedAchievements);
    }
  }, [format, selectedAchievements, activeMember, exportOptions]);

  // Pass full MemberProfile (name + aliases) when matched so aliases are highlighted as whole tokens
  const matchedHighlightMember = useMemo(() => {
    const name = highlightNameInput.trim();
    if (!name) return null;
    if (activeMember && activeMember.name === name) return activeMember;
    return members.find((m) => m.name === name) || null;
  }, [highlightNameInput, activeMember, members]);

  const effectiveHighlightTarget: HighlightTarget = useMemo(() => {
    if (format === 'bibtex' || !boldNameEnabled) return null;
    const name = highlightNameInput.trim();
    if (!name) return null;
    return matchedHighlightMember || name;
  }, [format, boldNameEnabled, highlightNameInput, matchedHighlightMember]);

  const highlightedExport = useMemo(
    () => buildHighlightedExport(renderedOutput, effectiveHighlightTarget),
    [renderedOutput, effectiveHighlightTarget]
  );

  const previewSegments = useMemo(
    () => splitHighlightSegments(renderedOutput, effectiveHighlightTarget),
    [renderedOutput, effectiveHighlightTarget]
  );

  const sqlPreviewText = useMemo(() => {
    if (!workspace) return '';
    return formatSelfHostSQL(workspace, members, achievements, sqlDialect);
  }, [workspace, members, achievements, sqlDialect]);

  const detectedFormat = useMemo<DetectedImportFormat>(
    () => (importRawText.trim() ? detectImportFormat(importRawText, importSourceName) : 'unknown'),
    [importRawText, importSourceName]
  );

  const apiBase = typeof window !== 'undefined' ? `${window.location.origin}/api/v1` : '/api/v1';

  const sampleMemberName = activeMember?.name || members[0]?.name || '林致远';
  const curlQueryExample = `curl -s "${apiBase}/achievements?member=${sampleMemberName}&category=paper&year_from=2024"`;
  const curlInvokeExample = `curl -s "${apiBase}/invoke?member=${sampleMemberName}&format=gbt7714&raw=1"`;
  const curlCreateExample = `# authors 中未匹配档案成员（姓名或别名）的作者默认记为外部作者（create_members: false）
curl -X POST "${apiBase}/achievements" \\
  -H "Content-Type: application/json" \\
  -d '{
    "category": "patent",
    "title": "一种面向异构边缘节点的多模态协同推理方法与系统",
    "date": "2026-03-15",
    "organization": "星海高等研究院",
    "code": "CN119800101A",
    "status": "实审中",
    "authors": "林致远, 苏清禾, 合作外部作者",
    "create_members": false,
    "tags": ["边缘智能", "多模态推理"],
    "detail": { "patent_type": "发明专利", "apply_no": "CN202610200101.8" }
  }'

# 上传证明材料（如合同书 / 获奖证书）并绑定到指定成果：
curl -X POST "${apiBase}/attachments/upload?filename=项目任务书.pdf&label=立项任务书&achievementId=ach_demo_001" \\
  -H "Content-Type: application/pdf" \\
  --data-binary @./项目任务书.pdf`;

  const copySnippet = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(`已复制${label}`, 'success');
    } catch {
      pushToast('复制失败', 'error');
    }
  };

  const toggleId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectFilteredBatch = (select: boolean) => {
    const filteredSet = new Set(filteredList.map((a) => a.id));
    if (select) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredSet])));
    } else {
      setSelectedIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    }
  };

  const applyPreset = (
    preset: 'all' | 'recent3' | 'lead' | 'noCollective' | 'papers' | 'projects' | 'none'
  ) => {
    if (preset === 'all' && preselectedIds && onClearPreselected) {
      onClearPreselected();
    }
    const currentYear = new Date().getFullYear();
    if (preset === 'all') {
      setSelectedIds(visibleAchievements.map((a) => a.id));
    } else if (preset === 'none') {
      setSelectedIds([]);
    } else if (preset === 'recent3') {
      setSelectedIds(
        visibleAchievements.filter((a) => a.year >= currentYear - 2).map((a) => a.id)
      );
    } else if (preset === 'noCollective') {
      setSelectedIds(
        visibleAchievements.filter((a) => !isCollectiveHonor(a)).map((a) => a.id)
      );
    } else if (preset === 'lead') {
      setSelectedIds(
        visibleAchievements
          .filter((a) => isEffectiveLead(a, activeMember?.id || null))
          .map((a) => a.id)
      );
    } else if (preset === 'papers') {
      setSelectedIds(
        visibleAchievements.filter((a) => a.category === 'paper').map((a) => a.id)
      );
    } else if (preset === 'projects') {
      setSelectedIds(
        visibleAchievements.filter((a) => a.category === 'project').map((a) => a.id)
      );
    }
  };

  const handleCopyPlain = async () => {
    try {
      const textToCopy =
        format === 'resume' && effectiveHighlightTarget
          ? highlightedExport.markdownText
          : renderedOutput;
      await navigator.clipboard.writeText(textToCopy);
      setCopiedMode('plain');
      pushToast('已复制纯文本', 'success');
      window.setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      pushToast('复制失败', 'error');
    }
  };

  const handleCopyRichWord = async () => {
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
        const htmlBlob = new Blob([highlightedExport.htmlText], { type: 'text/html' });
        const plainBlob = new Blob([renderedOutput], { type: 'text/plain' });
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': htmlBlob,
            'text/plain': plainBlob,
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(highlightedExport.markdownText);
      }
      setCopiedMode('rich');
      const labelName = highlightNameInput.trim();
      pushToast(
        effectiveHighlightTarget && labelName
          ? `已复制富文本（可直接粘贴至 Word/WPS，「${labelName}」自动加粗下划线）`
          : '已复制富文本（可直接粘贴至 Word/WPS）',
        'success'
      );
      window.setTimeout(() => setCopiedMode(null), 2000);
    } catch {
      await handleCopyPlain();
    }
  };

  const handleDownloadCurrentText = () => {
    const prefix = activeMember ? activeMember.name : '纪年录';
    const extMap: Record<CitationFormat, string> = {
      gbt7714: 'txt',
      resume: 'md',
      narrative: 'txt',
      bibtex: 'bib',
    };
    const nameMap: Record<CitationFormat, string> = {
      gbt7714: 'GBT7714',
      resume: '成果清单',
      narrative: '述职综述',
      bibtex: 'BibTeX',
    };
    const body =
      format === 'resume' && effectiveHighlightTarget
        ? highlightedExport.markdownText
        : renderedOutput;
    triggerTextDownload(`${prefix}_${nameMap[format]}.${extMap[format]}`, body);
    pushToast('已开始下载', 'success');
  };

  const handleDownloadWord = () => {
    if (format === 'bibtex') return;
    const prefix = activeMember ? activeMember.name : '纪年录';
    const nameMap: Record<Exclude<CitationFormat, 'bibtex'>, string> = {
      gbt7714: 'GBT7714参考文献',
      resume: '成果清单',
      narrative: '述职综述',
    };
    const title = `${prefix}_${nameMap[format]}`;
    const doc = buildWordDocument(highlightedExport.htmlText, title);
    triggerTextDownload(`${title}.doc`, doc, 'application/msword;charset=utf-8');
    pushToast('已导出 Word (.doc)', 'success');
  };

  const handleExportFullJson = () => {
    if (!workspace) return;
    const json = formatPortableJSON(workspace, members, achievements);
    triggerTextDownload(
      `jinianlu-archive-v1-${new Date().toISOString().slice(0, 10)}.json`,
      json,
      'application/json;charset=utf-8'
    );
    pushToast('已导出 JSON', 'success');
  };

  const handleExportSql = (dialect: 'postgresql' | 'sqlite') => {
    if (!workspace) return;
    const sql = formatSelfHostSQL(workspace, members, achievements, dialect);
    triggerTextDownload(
      `jinianlu-${dialect}-${new Date().toISOString().slice(0, 10)}.sql`,
      sql,
      'application/sql;charset=utf-8'
    );
    pushToast(`已导出 ${dialect.toUpperCase()} SQL`, 'success');
  };

  const handleExportMarkdownBook = () => {
    if (!workspace) return;
    const md = formatArchiveMarkdownBook(workspace, members, achievements);
    triggerTextDownload(
      `纪年录_${new Date().toISOString().slice(0, 10)}.md`,
      md,
      'text/markdown;charset=utf-8'
    );
    pushToast('已导出 Markdown', 'success');
  };

  const handleExportCsv = () => {
    const csv = formatCSV(
      subTab === 'invoke' ? selectedAchievements : achievements,
      subTab === 'invoke' ? activeMember?.id : null
    );
    triggerTextDownload(
      `纪年录_${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
    pushToast('已导出 CSV', 'success');
  };

  // Three-step Import handlers
  const runPreviewWithJson = async (jsonText: string, opts: ImportOptions) => {
    setPreviewLoading(true);
    try {
      const res = await previewImport(jsonText, opts);
      setImportPreview(res);
    } finally {
      setPreviewLoading(false);
    }
  };

  const analyzeAndPreview = async (rawText: string, filename = '') => {
    setParseError(null);
    setParseWarnings([]);
    setParseStats(null);
    setImportPreview(null);
    setConfirmReplace(false);

    if (!rawText.trim()) return;

    const prepared = prepareImportPayload(rawText, filename);
    if ('error' in prepared) {
      setPreparedJsonText('');
      setParseError(prepared.error);
      setParseWarnings(prepared.warnings);
      return;
    }

    setPreparedJsonText(prepared.jsonText);
    setParseWarnings(prepared.warnings);
    if (prepared.parsedCount !== null) {
      setParseStats({ count: prepared.parsedCount, skipped: prepared.skipped });
    }

    await runPreviewWithJson(prepared.jsonText, {
      replaceExisting,
      renameWorkspace,
      skipDuplicates,
    });
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setImportRawText(text);
      setImportSourceName(file.name);
      await analyzeAndPreview(text, file.name);
    } finally {
      e.target.value = '';
    }
  };

  const handleImportTextChange = (nextText: string) => {
    setImportRawText(nextText);
    if (!nextText.trim()) {
      setImportSourceName('');
    }
    // Clear stale preview when user edits raw input
    if (importPreview || preparedJsonText || parseError) {
      setImportPreview(null);
      setPreparedJsonText('');
      setParseError(null);
      setParseWarnings([]);
      setParseStats(null);
      setConfirmReplace(false);
    }
  };

  const handleToggleImportOption = async (
    key: 'skipDuplicates' | 'renameWorkspace' | 'replaceExisting',
    value: boolean
  ) => {
    const nextSkip = key === 'skipDuplicates' ? value : skipDuplicates;
    const nextRename = key === 'renameWorkspace' ? value : renameWorkspace;
    const nextReplace = key === 'replaceExisting' ? value : replaceExisting;

    if (key === 'skipDuplicates') setSkipDuplicates(value);
    if (key === 'renameWorkspace') setRenameWorkspace(value);
    if (key === 'replaceExisting') {
      setReplaceExisting(value);
      if (!value) setConfirmReplace(false);
    }

    if (preparedJsonText) {
      await runPreviewWithJson(preparedJsonText, {
        replaceExisting: nextReplace,
        renameWorkspace: nextRename,
        skipDuplicates: nextSkip,
      });
    }
  };

  const resetImportFlow = () => {
    setImportRawText('');
    setImportSourceName('');
    setPreparedJsonText('');
    setParseWarnings([]);
    setParseError(null);
    setParseStats(null);
    setImportPreview(null);
    setReplaceExisting(false);
    setRenameWorkspace(false);
    setSkipDuplicates(true);
    setConfirmReplace(false);
  };

  const handleCommitImport = async () => {
    if (!preparedJsonText || !importPreview) return;
    if (replaceExisting && !confirmReplace) return;
    const ok = await commitImport(preparedJsonText, {
      replaceExisting,
      renameWorkspace,
      skipDuplicates,
    });
    if (ok) {
      resetImportFlow();
    }
  };

  const memberNameOptions = useMemo(() => members.map((m) => m.name), [members]);

  return (
    <div className="space-y-7">
      {/* Header + 3 Sub-Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E2DDD3] pb-4">
        <h1 className="font-editorial text-3xl font-semibold text-[#1C1917]">调用与接口</h1>

        <div
          role="tablist"
          aria-label="调用与接口视图"
          className="inline-flex items-center gap-1 p-1 bg-[#EFECE5] self-start sm:self-auto"
        >
          {(
            [
              ['invoke', '文本调用'],
              ['api', 'Agent 接口'],
              ['migrate', '迁移导出'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={subTab === id}
              onClick={() => setSubTab(id)}
              className={`h-7 px-4 inline-flex items-center text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === id
                  ? 'bg-white text-[#1C1917] shadow-xs'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {subTab === 'invoke' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left Selection (collapsible on < lg screens) */}
          <section className="lg:col-span-5 bg-white border border-[#E2DDD3] p-5 flex flex-col gap-3.5 lg:h-[680px]">
            {/* Mobile Collapsible Header */}
            <div className="flex items-center justify-between h-8 shrink-0">
              <h2 className="font-editorial text-base font-semibold text-[#1C1917]">选择条目</h2>
              <div className="flex items-center gap-2">
                <span className="hidden lg:inline tabular-num text-xs text-[#78716C]">
                  已选 {selectedIds.length} / 共 {visibleAchievements.length}
                </span>
                <button
                  type="button"
                  aria-expanded={mobilePickerOpen}
                  onClick={() => setMobilePickerOpen((v) => !v)}
                  className="lg:hidden inline-flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
                >
                  <span className="tabular-num">
                    已选 {selectedIds.length} / {visibleAchievements.length} 项 ·{' '}
                    {mobilePickerOpen ? '收起选择' : '展开选择'}
                  </span>
                  {mobilePickerOpen ? (
                    <ChevronUp className="w-3.5 h-3.5 text-[#57534E]" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-[#57534E]" />
                  )}
                </button>
              </div>
            </div>

            <div
              className={`${
                mobilePickerOpen ? 'flex' : 'hidden'
              } lg:flex flex-col gap-3.5 flex-1 min-h-0`}
            >
              {preselectedIds && preselectedIds.length > 0 && (
                <div className="bg-[#F8F6F1] border border-[#E2DDD3] px-3 h-8 flex items-center justify-between gap-2 text-xs shrink-0">
                  <span className="text-[#1C1917] tabular-num">
                    已选入 {selectedIds.length} 项
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClearPreselected?.();
                      setSelectedIds(visibleAchievements.map((a) => a.id));
                    }}
                    className="text-[#1E3A5F] hover:underline shrink-0 cursor-pointer"
                  >
                    恢复全选
                  </button>
                </div>
              )}

              {/* Quick Presets */}
              <div className="flex flex-wrap gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => applyPreset('all')}
                  className="h-7 px-2.5 inline-flex items-center text-xs bg-[#F8F6F1] hover:bg-[#EFECE5] text-[#1C1917] transition-colors cursor-pointer"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset('recent3')}
                  className="h-7 px-2.5 inline-flex items-center text-xs bg-[#F8F6F1] hover:bg-[#EFECE5] text-[#1C1917] transition-colors cursor-pointer"
                >
                  近三年
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset('lead')}
                  className="h-7 px-2.5 inline-flex items-center text-xs bg-[#F8F6F1] hover:bg-[#EFECE5] text-[#1E3A5F] font-medium transition-colors cursor-pointer"
                >
                  {activeMember ? '本人牵头' : '牵头成果'}
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset('papers')}
                  className="h-7 px-2.5 inline-flex items-center text-xs bg-[#F8F6F1] hover:bg-[#EFECE5] text-[#1C1917] transition-colors cursor-pointer"
                >
                  论文
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset('projects')}
                  className="h-7 px-2.5 inline-flex items-center text-xs bg-[#F8F6F1] hover:bg-[#EFECE5] text-[#1C1917] transition-colors cursor-pointer"
                >
                  项目
                </button>
                {visibleAchievements.some((a) => isCollectiveHonor(a)) && (
                  <button
                    type="button"
                    onClick={() => applyPreset('noCollective')}
                    className="h-7 px-2.5 inline-flex items-center text-xs bg-[#F8F6F1] hover:bg-[#EFECE5] text-[#1F4E3D] font-medium transition-colors cursor-pointer"
                  >
                    排除集体
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => applyPreset('none')}
                  className="h-7 px-2.5 inline-flex items-center text-xs text-[#78716C] hover:text-[#1C1917] transition-colors cursor-pointer"
                >
                  清空
                </button>
              </div>

              {/* Keyword Filter for Entry Checklist */}
              <div className="space-y-1.5 pb-2.5 border-b border-[#EFECE5] shrink-0">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-[#78716C] absolute left-3 pointer-events-none" />
                  <input
                    type="text"
                    value={listQuery}
                    onChange={(e) => setListQuery(e.target.value)}
                    placeholder="检索条目..."
                    aria-label="检索可选条目"
                    className="w-full h-8 pl-8 pr-7 text-xs bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                  {listQuery && (
                    <button
                      type="button"
                      onClick={() => setListQuery('')}
                      aria-label="清空列表检索"
                      className="absolute right-2.5 text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {listQuery.trim() && filteredList.length > 0 && (
                  <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                    <span className="tabular-num">匹配 {filteredList.length} 项</span>
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => selectFilteredBatch(true)}
                        className="text-[#1E3A5F] hover:underline cursor-pointer"
                      >
                        勾选当前结果
                      </button>
                      <button
                        type="button"
                        onClick={() => selectFilteredBatch(false)}
                        className="text-[#78716C] hover:text-[#1C1917] hover:underline cursor-pointer"
                      >
                        取消当前结果
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {filteredList.length === 0 ? (
                <div className="flex-1 min-h-0 flex items-center justify-center py-8">
                  <p className="text-sm text-[#78716C] text-center">
                    {visibleAchievements.length === 0 ? '暂无可选条目' : '无匹配的条目'}
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[#EFECE5] flex-1 min-h-0 overflow-y-auto max-h-[360px] lg:max-h-none pr-1">
                  {filteredList.map((item) => {
                    const checked = selectedIds.includes(item.id);
                    const roleObj = activeMember
                      ? item.contributors.find((c) => c.memberId === activeMember.id)
                      : null;
                    return (
                      <label
                        key={item.id}
                        className="flex items-start gap-3 py-2.5 cursor-pointer hover:bg-[#FBF9F5] px-2 -mx-2 transition-colors"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleId(item.id)}
                          className="mt-1 accent-[#1E3A5F] w-4 h-4 shrink-0 cursor-pointer"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="text-sm font-medium text-[#1C1917] leading-snug">
                            {item.title}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#78716C]">
                            <span className="text-[#1E3A5F]">
                              {CATEGORY_META[item.category].shortLabel}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-num">{item.date}</span>
                            {roleObj && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#8C6239]">{roleObj.role}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Right Preview (natural height on < lg, fixed height on lg+) */}
          <section className="lg:col-span-7 bg-white border border-[#E2DDD3] p-5 flex flex-col gap-3.5 lg:h-[680px]">
            <div className="flex flex-wrap items-center justify-between gap-2.5 shrink-0">
              <div
                role="tablist"
                aria-label="输出格式"
                className="inline-flex flex-wrap items-center gap-0.5 p-0.5 bg-[#EFECE5]"
              >
                {(
                  [
                    ['gbt7714', 'GB/T 7714'],
                    ['resume', '简历清单'],
                    ['narrative', '述职段落'],
                    ['bibtex', 'BibTeX'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={format === key}
                    onClick={() => setFormat(key)}
                    className={`h-7 px-3 inline-flex items-center text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      format === key
                        ? 'bg-white text-[#1C1917] shadow-xs'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {format !== 'bibtex' && (
                  <button
                    type="button"
                    onClick={() => void handleCopyRichWord()}
                    title="带宋体/Times New Roman 排版及本人姓名加粗下划线，可直接粘贴到 Word / WPS / 飞书"
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedMode === 'rich' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedMode === 'rich' ? '已复制富文本' : '复制富文本 (Word/WPS)'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleCopyPlain()}
                  className={`inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    format === 'bibtex'
                      ? 'bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524]'
                      : 'border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5]'
                  }`}
                >
                  {copiedMode === 'plain' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedMode === 'plain' ? '已复制' : '复制纯文本'}
                </button>

                {format !== 'bibtex' && (
                  <button
                    type="button"
                    onClick={handleDownloadWord}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium border border-[#1E3A5F] text-[#1E3A5F] hover:bg-[#EEF2F6] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    下载 Word (.doc)
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleDownloadCurrentText}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  下载
                </button>

                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  CSV
                </button>
              </div>
            </div>

            {/* Export Options Bar (GB/T 7714 & Resume) */}
            {(format === 'gbt7714' || format === 'resume') && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-[#FBF9F5] border border-[#E2DDD3] px-3.5 py-2 text-xs shrink-0">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="export-author-limit" className="text-[#78716C] whitespace-nowrap">
                    作者署名
                  </label>
                  <select
                    id="export-author-limit"
                    value={String(authorLimit)}
                    onChange={(e) => setAuthorLimit(Number(e.target.value))}
                    className="h-7 px-2 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                  >
                    <option value="3">前 3 位后简写 (等 / et al.)</option>
                    <option value="0">列出全部作者</option>
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <label htmlFor="export-numbering" className="text-[#78716C] whitespace-nowrap">
                    编号
                  </label>
                  <select
                    id="export-numbering"
                    value={numbering}
                    onChange={(e) => setNumbering(e.target.value as CitationNumbering)}
                    className="h-7 px-2 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                  >
                    <option value="continuous">全文连续</option>
                    <option value="per-group">各分组重编</option>
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <label htmlFor="export-order" className="text-[#78716C] whitespace-nowrap">
                    排序
                  </label>
                  <select
                    id="export-order"
                    value={order}
                    onChange={(e) => setOrder(e.target.value as CitationOrder)}
                    className="h-7 px-2 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                  >
                    <option value="date_desc">时间倒序</option>
                    <option value="date_asc">时间正序</option>
                    <option value="category">按类别分组</option>
                    <option value="level">按级别优先</option>
                  </select>
                </div>
              </div>
            )}

            {/* Author Name Highlight Bar (supports member aliases) */}
            {format !== 'bibtex' && (
              <div className="min-h-10 flex flex-wrap items-center justify-between gap-2.5 bg-[#F8F6F1] border border-[#E2DDD3] px-3.5 py-1.5 text-xs shrink-0">
                <label className="inline-flex items-center gap-2 text-[#1C1917] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={boldNameEnabled}
                    onChange={(e) => setBoldNameEnabled(e.target.checked)}
                    className="accent-[#1E3A5F] w-3.5 h-3.5 cursor-pointer"
                  />
                  <Highlighter className="w-3.5 h-3.5 text-[#8C6239]" />
                  <span>加粗并下划线姓名</span>
                </label>

                {boldNameEnabled && (
                  <div className="flex flex-wrap items-center gap-2">
                    {matchedHighlightMember && matchedHighlightMember.aliases.length > 0 && (
                      <span
                        className="text-[11px] text-[#78716C]"
                        title={`同时高亮别名：${matchedHighlightMember.aliases.join('、')}`}
                      >
                        含 {matchedHighlightMember.aliases.length} 个别名
                      </span>
                    )}
                    <div className="flex items-center gap-1.5">
                      <span className="text-[#78716C]">标记姓名</span>
                      <ComboSelect
                        value={highlightNameInput}
                        maxLength={BLUEPRINT_LIMITS.MEMBER_NAME_MAX}
                        options={memberNameOptions}
                        onChange={setHighlightNameInput}
                        placeholder="输入或选择姓名"
                        ariaLabel="高亮标记姓名"
                        className="w-32"
                        inputClassName="w-full h-7 px-2.5 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] font-medium focus:outline-none focus:border-[#1E3A5F]"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="bg-[#F8F6F1] border border-[#E2DDD3] p-5 flex-1 min-h-0 flex flex-col">
              <pre className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.8] text-[#1C1917] font-sans flex-1 min-h-0 lg:overflow-y-auto pr-1">
                {previewSegments.map((seg, idx) =>
                  seg.emphasized ? (
                    <strong
                      key={idx}
                      className="font-semibold text-[#1C1917] underline decoration-[#8C6239] decoration-2 underline-offset-4 bg-[#EFECE5] px-0.5"
                    >
                      {seg.text}
                    </strong>
                  ) : (
                    <React.Fragment key={idx}>{seg.text}</React.Fragment>
                  )
                )}
              </pre>
            </div>
          </section>
        </div>
      )}

      {subTab === 'api' && (
        <div className="space-y-6">
          {/* Base URL + OpenAPI */}
          <section className="bg-white border border-[#E2DDD3] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-editorial text-lg font-semibold text-[#1C1917]">REST API</h2>
              <a
                href="/api/v1/openapi.json"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] hover:underline"
              >
                OpenAPI 3.1 JSON
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>

            <div className="flex items-center justify-between gap-3 bg-[#F8F6F1] border border-[#E2DDD3] px-4 h-10 text-xs font-mono">
              <span className="truncate text-[#1C1917]">{apiBase}</span>
              <button
                type="button"
                onClick={() => void copySnippet(apiBase, '接口地址')}
                className="inline-flex items-center gap-1 text-[#1E3A5F] hover:underline shrink-0 cursor-pointer font-sans"
              >
                <Copy className="w-3.5 h-3.5" />
                复制
              </button>
            </div>

            {/* External authors convention note */}
            <div className="bg-[#F8F6F1] border border-[#E2DDD3] px-4 py-3 text-xs text-[#57534E] leading-relaxed">
              <strong className="text-[#1C1917] font-medium">外部作者约定：</strong>
              通过 <code className="font-mono text-[#1C1917]">POST /api/v1/achievements</code>{' '}
              录入成果时，默认{' '}
              <code className="font-mono text-[#1C1917]">create_members: false</code>
              ：与现有档案成员姓名或别名（<code className="font-mono text-[#1C1917]">aliases</code>
              ）匹配的作者自动关联，其余合作者以{' '}
              <code className="font-mono text-[#1C1917]">memberId: ""</code>{' '}
              记为外部作者（完整保留署名位次与引文格式，但不创建成员档案、不计入统计）。
            </div>

            {/* Endpoints Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E2DDD3] text-[#78716C]">
                    <th className="py-2 pr-3 font-medium w-20">Method</th>
                    <th className="py-2 px-3 font-medium">Path</th>
                    <th className="py-2 pl-3 font-medium">用途</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFECE5]">
                  {API_ENDPOINTS.map((ep) => (
                    <tr key={`${ep.method}-${ep.path}`}>
                      <td className="py-2 pr-3 font-mono font-medium text-[#1E3A5F]">
                        {ep.method}
                      </td>
                      <td className="py-2 px-3 font-mono text-[#1C1917] whitespace-nowrap">
                        {ep.path}
                      </td>
                      <td className="py-2 pl-3 text-[#57534E]">{ep.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="text-xs text-[#78716C] pt-1">
              可选鉴权：在 Docker 环境变量配置{' '}
              <code className="font-mono text-[#1C1917]">JINIANLU_API_TOKEN</code> 后，请求头携带{' '}
              <code className="font-mono text-[#1C1917]">Authorization: Bearer &lt;token&gt;</code>。
            </p>
          </section>

          {/* Ready-to-use Agent curl snippets */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
            <div className="bg-white border border-[#E2DDD3] p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between shrink-0">
                <h3 className="text-sm font-semibold text-[#1C1917]">查询 / 调取示例</h3>
                <button
                  type="button"
                  onClick={() =>
                    void copySnippet(`${curlQueryExample}\n\n${curlInvokeExample}`, '查询命令')
                  }
                  className="inline-flex items-center gap-1 text-xs text-[#1E3A5F] hover:underline cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  复制
                </button>
              </div>
              <pre className="bg-[#1C1917] text-[#E7E5E4] p-4 text-xs font-mono leading-relaxed overflow-auto flex-1">
                {`# 1. 条件查询 JSON\n${curlQueryExample}\n\n# 2. 直接调取 GB/T 7714 纯文本\n${curlInvokeExample}`}
              </pre>
            </div>

            <div className="bg-white border border-[#E2DDD3] p-5 flex flex-col gap-3">
              <div className="flex items-center justify-between shrink-0">
                <h3 className="text-sm font-semibold text-[#1C1917]">Agent 自动录入示例</h3>
                <button
                  type="button"
                  onClick={() => void copySnippet(curlCreateExample, '录入命令')}
                  className="inline-flex items-center gap-1 text-xs text-[#1E3A5F] hover:underline cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  复制
                </button>
              </div>
              <pre className="bg-[#1C1917] text-[#E7E5E4] p-4 text-xs font-mono leading-relaxed overflow-auto flex-1">
                {curlCreateExample}
              </pre>
            </div>
          </section>
        </div>
      )}

      {subTab === 'migrate' && (
        <div className="space-y-6">
          {/* Export Cards */}
          <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 items-stretch">
            <div className="bg-white border border-[#E2DDD3] p-5 flex flex-col justify-between gap-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <FileJson className="w-5 h-5 text-[#1E3A5F] shrink-0" />
                  <span className="text-xs text-[#78716C] tabular-num">
                    {members.length} 成员 · {achievements.length} 成果
                  </span>
                </div>
                <h3 className="font-editorial text-base font-semibold text-[#1C1917]">JSON 快照</h3>
              </div>
              <button
                type="button"
                onClick={handleExportFullJson}
                className="w-full h-9 px-3 inline-flex items-center justify-center text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
              >
                下载 .json
              </button>
            </div>

            <div className="bg-white border border-[#E2DDD3] p-5 flex flex-col justify-between gap-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Database className="w-5 h-5 text-[#8C6239] shrink-0" />
                </div>
                <h3 className="font-editorial text-base font-semibold text-[#1C1917]">PostgreSQL</h3>
              </div>
              <button
                type="button"
                onClick={() => handleExportSql('postgresql')}
                className="w-full h-9 px-3 inline-flex items-center justify-center text-xs font-medium border border-[#1C1917] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                下载 .sql
              </button>
            </div>

            <div className="bg-white border border-[#E2DDD3] p-5 flex flex-col justify-between gap-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <FileCode2 className="w-5 h-5 text-[#1F4E3D] shrink-0" />
                </div>
                <h3 className="font-editorial text-base font-semibold text-[#1C1917]">SQLite</h3>
              </div>
              <button
                type="button"
                onClick={() => handleExportSql('sqlite')}
                className="w-full h-9 px-3 inline-flex items-center justify-center text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                下载 .sql
              </button>
            </div>

            <div className="bg-white border border-[#E2DDD3] p-5 flex flex-col justify-between gap-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <FileText className="w-5 h-5 text-[#57534E] shrink-0" />
                </div>
                <h3 className="font-editorial text-base font-semibold text-[#1C1917]">Markdown / CSV</h3>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleExportMarkdownBook}
                  className="h-9 px-2 inline-flex items-center justify-center text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
                >
                  .md
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="h-9 px-2 inline-flex items-center justify-center text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
                >
                  .csv
                </button>
              </div>
            </div>
          </section>

          {/* SQL Preview */}
          <section className="bg-white border border-[#E2DDD3] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-editorial text-base font-semibold text-[#1C1917]">SQL 脚本预览</h3>
              <div className="flex items-center gap-3">
                <div
                  role="group"
                  aria-label="SQL 方言"
                  className="inline-flex h-8 p-0.5 bg-[#EFECE5]"
                >
                  <button
                    type="button"
                    aria-pressed={sqlDialect === 'postgresql'}
                    onClick={() => setSqlDialect('postgresql')}
                    className={`h-full px-2.5 inline-flex items-center text-xs cursor-pointer ${
                      sqlDialect === 'postgresql' ? 'bg-white text-[#1C1917]' : 'text-[#57534E]'
                    }`}
                  >
                    PostgreSQL
                  </button>
                  <button
                    type="button"
                    aria-pressed={sqlDialect === 'sqlite'}
                    onClick={() => setSqlDialect('sqlite')}
                    className={`h-full px-2.5 inline-flex items-center text-xs cursor-pointer ${
                      sqlDialect === 'sqlite' ? 'bg-white text-[#1C1917]' : 'text-[#57534E]'
                    }`}
                  >
                    SQLite
                  </button>
                </div>
                <button
                  type="button"
                  aria-expanded={showSqlPreview}
                  onClick={() => setShowSqlPreview((v) => !v)}
                  className="text-xs font-medium text-[#1E3A5F] hover:underline cursor-pointer"
                >
                  {showSqlPreview ? '收起' : '展开'}
                </button>
              </div>
            </div>

            {showSqlPreview && (
              <pre className="bg-[#1C1917] text-[#E7E5E4] p-4 text-xs font-mono leading-relaxed overflow-x-auto max-h-72 overflow-y-auto">
                {sqlPreviewText}
              </pre>
            )}
          </section>

          {/* Three-Step Data Import (JSON + BibTeX + CSV) */}
          <section className="bg-white border border-[#E2DDD3] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <h3 className="font-editorial text-lg font-semibold text-[#1C1917]">
                  数据导入（JSON / BibTeX / CSV）
                </h3>
                <p className="text-xs text-[#78716C]">
                  支持纪年录 JSON 快照、外部台账 JSON、BibTeX（.bib）与 CSV 表格；先解析预览，确认后再写入。
                </p>
              </div>
              {importRawText.trim() && (
                <span
                  className={`inline-flex items-center h-6 px-2.5 text-[11px] font-medium border ${FORMAT_BADGE_META[detectedFormat].cls}`}
                >
                  识别格式：{FORMAT_BADGE_META[detectedFormat].label}
                </span>
              )}
            </div>

            {/* Step 1: Pick file or paste */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.bib,.bibtex,.csv,application/json,text/csv,text/plain"
                  onChange={(e) => void handleFileUpload(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={syncing || previewLoading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#162C49] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  选择 .json / .bib / .csv 文件
                </button>

                {importSourceName && (
                  <span className="text-xs text-[#57534E] font-mono truncate max-w-xs">
                    {importSourceName}
                  </span>
                )}

                {(importRawText.trim() || importPreview) && (
                  <button
                    type="button"
                    onClick={resetImportFlow}
                    className="text-xs text-[#78716C] hover:text-[#1C1917] hover:underline cursor-pointer"
                  >
                    清空
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                <label htmlFor="import-paste-input" className="sr-only">
                  粘贴 JSON、BibTeX 或 CSV 内容
                </label>
                <textarea
                  id="import-paste-input"
                  value={importRawText}
                  onChange={(e) => handleImportTextChange(e.target.value)}
                  rows={5}
                  placeholder={
                    '粘贴 JSON 快照、BibTeX (@article{...}) 或带表头的 CSV 文本，然后点击「解析预览」...'
                  }
                  className="w-full p-3 text-xs font-mono bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                />

                {!importPreview && (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={syncing || previewLoading || !importRawText.trim()}
                      onClick={() => void analyzeAndPreview(importRawText, importSourceName)}
                      className="h-9 px-4 inline-flex items-center text-xs font-medium border border-[#1C1917] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer disabled:opacity-40"
                    >
                      {previewLoading ? '正在解析预览...' : '解析预览'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Parser Error / Warnings */}
            {parseError && (
              <div className="bg-[#FEF2F2] border border-[#FECACA] px-4 py-3 text-xs text-[#991B1B]">
                {parseError}
              </div>
            )}

            {parseWarnings.length > 0 && (
              <div className="bg-[#FFFBEB] border border-[#FDE68A] px-4 py-3 text-xs text-[#92400E] space-y-1">
                <div className="font-medium">
                  解析提示
                  {parseStats
                    ? `（已转换 ${parseStats.count} 条${
                        parseStats.skipped > 0 ? `，跳过 ${parseStats.skipped} 条空行/无效项` : ''
                      }）`
                    : ''}
                </div>
                <ul className="list-disc pl-4 space-y-0.5 max-h-28 overflow-y-auto">
                  {parseWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Step 2: Preview Card */}
            {importPreview && (
              <div className="border border-[#D6CFC2] bg-[#FBF9F5] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2DDD3] pb-3">
                  <h4 className="font-editorial text-base font-semibold text-[#1C1917]">
                    导入预览
                  </h4>
                  {previewLoading && (
                    <span className="text-xs text-[#78716C]">正在重新计算...</span>
                  )}
                </div>

                {/* Counts Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="bg-white border border-[#E2DDD3] px-3 py-2.5">
                    <div className="text-[11px] text-[#78716C]">新增成果</div>
                    <div className="text-lg font-semibold text-[#1F4E3D] tabular-num">
                      +{importPreview.achievementsNew}
                    </div>
                  </div>
                  <div className="bg-white border border-[#E2DDD3] px-3 py-2.5">
                    <div className="text-[11px] text-[#78716C]">更新成果</div>
                    <div className="text-lg font-semibold text-[#1E3A5F] tabular-num">
                      {importPreview.achievementsUpdated}
                    </div>
                  </div>
                  <div className="bg-white border border-[#E2DDD3] px-3 py-2.5">
                    <div className="text-[11px] text-[#78716C]">新增成员</div>
                    <div className="text-lg font-semibold text-[#1F4E3D] tabular-num">
                      +{importPreview.membersNew}
                    </div>
                  </div>
                  <div className="bg-white border border-[#E2DDD3] px-3 py-2.5">
                    <div className="text-[11px] text-[#78716C]">更新成员</div>
                    <div className="text-lg font-semibold text-[#1E3A5F] tabular-num">
                      {importPreview.membersUpdated}
                    </div>
                  </div>
                  <div className="bg-white border border-[#E2DDD3] px-3 py-2.5">
                    <div className="text-[11px] text-[#78716C]">关联成员作者人次</div>
                    <div className="text-lg font-semibold text-[#1C1917] tabular-num">
                      {importPreview.linkedAuthors}
                    </div>
                  </div>
                  <div className="bg-white border border-[#E2DDD3] px-3 py-2.5">
                    <div className="text-[11px] text-[#78716C]">外部作者人次</div>
                    <div className="text-lg font-semibold text-[#78716C] tabular-num">
                      {importPreview.externalAuthors}
                    </div>
                  </div>
                </div>

                <p className="text-xs text-[#57534E]">
                  与档案成员姓名或别名一致的作者将自动关联，其余作为外部作者记录（不计入统计）。
                </p>

                {/* Duplicate list */}
                {importPreview.duplicates.length > 0 && (
                  <div className="bg-white border border-[#E2DDD3] p-3.5 space-y-2">
                    <div className="text-xs font-medium text-[#8C6239]">
                      检测到 {importPreview.duplicates.length} 项疑似重复
                      {skipDuplicates ? '（已设为自动跳过）' : '（将作为新条目导入）'}
                    </div>
                    <div className="divide-y divide-[#EFECE5] max-h-44 overflow-y-auto text-xs">
                      {importPreview.duplicates.map((dup, idx) => (
                        <div key={`${dup.existingId}-${idx}`} className="py-2 space-y-0.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-[#1C1917]">
                              导入：{dup.incomingTitle}
                            </span>
                            <span className="text-[11px] px-1.5 py-0.5 bg-[#F8F6F1] border border-[#E2DDD3] text-[#8C6239] shrink-0">
                              {dup.reason}
                            </span>
                          </div>
                          <div className="text-[#78716C]">现有：{dup.existingTitle}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Import Options */}
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 pt-1 text-xs">
                  <label className="inline-flex items-center gap-2 text-[#1C1917] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipDuplicates}
                      disabled={previewLoading}
                      onChange={(e) =>
                        void handleToggleImportOption('skipDuplicates', e.target.checked)
                      }
                      className="accent-[#1E3A5F] w-4 h-4 cursor-pointer"
                    />
                    跳过疑似重复
                  </label>

                  {importPreview.workspaceName && (
                    <label className="inline-flex items-center gap-2 text-[#1C1917] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={renameWorkspace}
                        disabled={previewLoading}
                        onChange={(e) =>
                          void handleToggleImportOption('renameWorkspace', e.target.checked)
                        }
                        className="accent-[#1E3A5F] w-4 h-4 cursor-pointer"
                      />
                      <span>
                        采用文件中的档案室名称（{importPreview.workspaceName}）
                      </span>
                    </label>
                  )}

                  <label className="inline-flex items-center gap-2 text-[#991B1B] font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={replaceExisting}
                      disabled={previewLoading}
                      onChange={(e) =>
                        void handleToggleImportOption('replaceExisting', e.target.checked)
                      }
                      className="accent-[#991B1B] w-4 h-4 cursor-pointer"
                    />
                    覆盖现有数据
                  </label>
                </div>

                {/* Extra confirmation when replaceExisting is ON */}
                {replaceExisting && (
                  <div className="bg-[#FEF2F2] border border-[#FECACA] p-4 space-y-3 text-xs">
                    <div className="flex items-start gap-2 text-[#991B1B]">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <p className="font-semibold">
                          高风险操作：将替换当前全部数据
                        </p>
                        <p className="text-[#7F1D1D] leading-relaxed">
                          确认后，当前档案室中的{' '}
                          <strong className="tabular-num">{achievements.length} 项成果</strong>、
                          <strong className="tabular-num">{members.length} 位成员</strong>{' '}
                          将被完全替换。服务端在执行导入前也会自动创建一份本地备份，但仍建议您先手动留存一份
                          JSON。
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <button
                        type="button"
                        onClick={handleExportFullJson}
                        className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium bg-white border border-[#FCA5A5] text-[#991B1B] hover:bg-[#FEE2E2] transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        先下载 JSON 备份
                      </button>

                      <label className="inline-flex items-center gap-2 text-[#991B1B] font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={confirmReplace}
                          onChange={(e) => setConfirmReplace(e.target.checked)}
                          className="accent-[#991B1B] w-4 h-4 cursor-pointer"
                        />
                        我已了解风险，确认覆盖现有 {achievements.length} 项成果与 {members.length}{' '}
                        位成员
                      </label>
                    </div>
                  </div>
                )}

                {/* Step 3: Commit / Cancel */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2DDD3]">
                  <span className="text-[11px] text-[#78716C]">
                    服务端将在导入前自动备份当前数据。
                  </span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={resetImportFlow}
                      className="h-9 px-4 inline-flex items-center text-xs font-medium border border-[#E2DDD3] bg-white text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={
                        syncing ||
                        previewLoading ||
                        (replaceExisting && !confirmReplace)
                      }
                      onClick={() => void handleCommitImport()}
                      className={`h-9 px-5 inline-flex items-center text-xs font-medium text-white transition-colors cursor-pointer disabled:opacity-40 ${
                        replaceExisting
                          ? 'bg-[#991B1B] hover:bg-[#7F1D1D]'
                          : 'bg-[#1C1917] hover:bg-[#292524]'
                      }`}
                    >
                      {syncing ? '正在导入...' : replaceExisting ? '确认覆盖导入' : '确认导入'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
