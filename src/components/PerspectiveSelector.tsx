import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, RotateCcw, Search, User, Users } from 'lucide-react';
import { Achievement, ActivePerspective, MemberProfile } from '../types/archive';
import { isLeadContributor } from '../lib/validation';
import { personNameKey } from '../lib/dataHygiene';

interface PerspectiveSelectorProps {
  perspective: ActivePerspective;
  onSelect: (next: ActivePerspective) => void;
  members: MemberProfile[];
  achievements: Achievement[];
}

interface RankedMember {
  member: MemberProfile;
  totalCount: number;
  leadCount: number;
}

type OptionEntry =
  | { kind: 'all'; value: 'all' }
  | { kind: 'member'; value: string; entry: RankedMember; matchedAlias: string | null };

export const PerspectiveSelector: React.FC<PerspectiveSelectorProps> = ({
  perspective,
  onSelect,
  members,
  achievements,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const baseId = useId().replace(/:/g, '');
  const listboxId = `${baseId}-perspective-listbox`;
  const optionId = (idx: number) => `${baseId}-perspective-opt-${idx}`;

  const rankedMembers = useMemo<RankedMember[]>(() => {
    return members
      .map((m) => {
        const owned = achievements.filter(
          (a) => a.memberIds.includes(m.id) || a.contributors.some((c) => c.memberId === m.id)
        );
        const leadCount = owned.filter((a) => isLeadContributor(a, m.id)).length;
        return {
          member: m,
          totalCount: owned.length,
          leadCount,
        };
      })
      .sort((a, b) => {
        if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
        if (b.leadCount !== a.leadCount) return b.leadCount - a.leadCount;
        return a.member.name.localeCompare(b.member.name, 'zh-CN');
      });
  }, [members, achievements]);

  const options = useMemo<OptionEntry[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return [
        { kind: 'all', value: 'all' },
        ...rankedMembers.map(
          (entry): OptionEntry => ({ kind: 'member', value: entry.member.id, entry, matchedAlias: null })
        ),
      ];
    }
    const qKey = personNameKey(query);
    const result: OptionEntry[] = [];
    for (const entry of rankedMembers) {
      const { member } = entry;
      const aliases = member.aliases || [];
      const plainHit = [member.name, member.title, member.affiliation, ...member.researchAreas]
        .join(' ')
        .toLowerCase()
        .includes(q);
      // Loose name-key hit on the main name (spacing / punctuation / case differences).
      const nameKeyHit = Boolean(qKey) && personNameKey(member.name).includes(qKey);
      if (plainHit || nameKeyHit) {
        result.push({ kind: 'member', value: member.id, entry, matchedAlias: null });
        continue;
      }
      const aliasHit = aliases.find(
        (alias) =>
          alias.toLowerCase().includes(q) || (Boolean(qKey) && personNameKey(alias).includes(qKey))
      );
      if (aliasHit) result.push({ kind: 'member', value: member.id, entry, matchedAlias: aliasHit });
    }
    return result;
  }, [rankedMembers, query]);

  const activeEntry = useMemo(
    () => (perspective === 'all' ? null : rankedMembers.find((r) => r.member.id === perspective) || null),
    [perspective, rankedMembers]
  );

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) window.setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const choose = (value: ActivePerspective) => {
    onSelect(value);
    close(true);
  };

  // Open: focus search & highlight the current selection.
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const currentIdx = perspective === 'all' ? 0 : options.findIndex((o) => o.value === perspective);
    setActiveIndex(currentIdx >= 0 ? currentIdx : 0);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);

    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
    // Only re-run on open/close; options/perspective are read for the initial highlight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the highlight in range as the filtered list changes.
  useEffect(() => {
    if (!open) return;
    setActiveIndex((idx) => (options.length === 0 ? 0 : Math.min(idx, options.length - 1)));
  }, [options.length, open]);

  // Scroll the active option into view.
  useEffect(() => {
    if (!open) return;
    const el = document.getElementById(optionId(activeIndex));
    el?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, open]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (options.length === 0 && e.key !== 'Escape' && e.key !== 'Tab') return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setActiveIndex((idx) => (idx + 1) % options.length);
        break;
      case 'ArrowUp':
        e.preventDefault();
        setActiveIndex((idx) => (idx - 1 + options.length) % options.length);
        break;
      case 'Home':
        e.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        e.preventDefault();
        setActiveIndex(options.length - 1);
        break;
      case 'PageDown':
        e.preventDefault();
        setActiveIndex((idx) => Math.min(options.length - 1, idx + 8));
        break;
      case 'PageUp':
        e.preventDefault();
        setActiveIndex((idx) => Math.max(0, idx - 8));
        break;
      case 'Enter': {
        e.preventDefault();
        const opt = options[activeIndex];
        if (opt) choose(opt.value);
        break;
      }
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case 'Tab':
        setOpen(false);
        break;
      default:
        break;
    }
  };

  const handleQueryChange = (value: string) => {
    setQuery(value);
    setActiveIndex(0);
  };

  const activeDescendant = open && options[activeIndex] ? optionId(activeIndex) : undefined;

  return (
    <div ref={containerRef} className="relative inline-flex items-center gap-2">
      <span className="text-[#78716C] whitespace-nowrap" aria-hidden="true">
        视角
      </span>

      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          onKeyDown={(e) => {
            if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault();
              setOpen(true);
            }
          }}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          aria-label={`切换成员视角，当前：${activeEntry ? activeEntry.member.name : '全部成员'}`}
          className={`inline-flex items-center gap-2 h-7 px-2.5 text-xs border transition-colors cursor-pointer ${
            activeEntry
              ? 'bg-white border-[#1E3A5F]/45 text-[#1C1917]'
              : 'bg-white border-[#E2DDD3] text-[#1C1917] hover:border-[#1C1917]/40'
          }`}
        >
          {activeEntry ? (
            <>
              <User className="w-3.5 h-3.5 text-[#1E3A5F] shrink-0" aria-hidden="true" />
              <span className="font-semibold text-[#1C1917] whitespace-nowrap">
                {activeEntry.member.name}
              </span>
              {activeEntry.member.title && (
                <span className="text-[#78716C] hidden sm:inline truncate max-w-[110px]">
                  · {activeEntry.member.title}
                </span>
              )}
              <span className="tabular-num text-[#1E3A5F] whitespace-nowrap">
                ({activeEntry.totalCount})
              </span>
            </>
          ) : (
            <>
              <Users className="w-3.5 h-3.5 text-[#57534E] shrink-0" aria-hidden="true" />
              <span className="font-medium whitespace-nowrap">全部成员</span>
              <span className="tabular-num text-[#78716C] whitespace-nowrap">
                ({members.length}人 · {achievements.length}项)
              </span>
            </>
          )}
          <ChevronDown
            aria-hidden="true"
            className={`w-3.5 h-3.5 text-[#78716C] transition-transform duration-150 ${
              open ? 'rotate-180 text-[#1E3A5F]' : ''
            }`}
          />
        </button>

        {open && (
          <div className="absolute left-0 top-full mt-1 z-50 w-72 sm:w-80 bg-white border border-[#D4CEC2] shadow-lg">
            <div className="p-2 border-b border-[#EFECE5] bg-[#F8F6F1]">
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-[#78716C] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  ref={inputRef}
                  type="text"
                  role="combobox"
                  aria-label="搜索成员（姓名、别名、职称、方向）"
                  aria-expanded={open}
                  aria-controls={listboxId}
                  aria-autocomplete="list"
                  aria-activedescendant={activeDescendant}
                  value={query}
                  onChange={(e) => handleQueryChange(e.target.value)}
                  onKeyDown={handleInputKeyDown}
                  placeholder="搜索姓名、别名、职称、方向..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>
              <p className="mt-1.5 px-0.5 text-[10px] text-[#A8A29E]">↑↓ 选择 · Enter 确认 · Esc 关闭</p>
            </div>

            <div
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-label="成员视角"
              className="max-h-72 overflow-y-auto divide-y divide-[#F3EFE6]"
            >
              {options.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-[#78716C]" role="presentation">
                  无匹配成员
                </div>
              ) : (
                options.map((opt, idx) => {
                  const isActive = idx === activeIndex;
                  if (opt.kind === 'all') {
                    const isSelected = perspective === 'all';
                    return (
                      <div
                        key="__all__"
                        id={optionId(idx)}
                        role="option"
                        aria-selected={isSelected}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => choose('all')}
                        className={`w-full px-3 py-2.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          isSelected ? 'text-[#1E3A5F] font-semibold' : 'text-[#1C1917]'
                        } ${isActive ? 'bg-[#EFECE5]' : isSelected ? 'bg-[#1E3A5F]/8' : ''}`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>全部成员</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 tabular-num text-[#78716C]">
                          <span>{achievements.length} 项</span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-[#1E3A5F]" aria-hidden="true" />}
                        </span>
                      </div>
                    );
                  }

                  const { member, totalCount, leadCount } = opt.entry;
                  const isSelected = perspective === member.id;
                  return (
                    <div
                      key={member.id}
                      id={optionId(idx)}
                      role="option"
                      aria-selected={isSelected}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => choose(member.id)}
                      className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected ? 'text-[#1E3A5F]' : 'text-[#1C1917]'
                      } ${isActive ? 'bg-[#EFECE5]' : isSelected ? 'bg-[#1E3A5F]/8' : ''}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium truncate">{member.name}</span>
                          {member.title && (
                            <span className="text-[11px] text-[#78716C] truncate">{member.title}</span>
                          )}
                        </div>
                        {opt.matchedAlias && (
                          <div className="text-[10px] text-[#78716C] truncate">别名：{opt.matchedAlias}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0 tabular-num text-[11px]">
                        <span className="text-[#57534E]">{totalCount} 项</span>
                        {leadCount > 0 && <span className="text-[#8C6239]">牵头 {leadCount}</span>}
                        {isSelected && <Check className="w-3.5 h-3.5 text-[#1E3A5F]" aria-hidden="true" />}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {perspective !== 'all' && (
        <button
          type="button"
          onClick={() => onSelect('all')}
          title="切回全部成员视角"
          aria-label="切回全部成员视角"
          className="inline-flex items-center gap-1 h-7 px-2 text-[11px] text-[#57534E] hover:text-[#1C1917] hover:bg-white border border-transparent hover:border-[#E2DDD3] transition-colors whitespace-nowrap cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" aria-hidden="true" />
          切回全员
        </button>
      )}
    </div>
  );
};
