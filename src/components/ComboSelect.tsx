import React, { useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface ComboSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: string[];
  placeholder?: string;
  maxLength?: number;
  className?: string;
  inputClassName?: string;
  ariaLabel?: string;
  disabled?: boolean;
  /** Optional id for the input (so an external <label htmlFor> can point at it). */
  id?: string;
  /** Marks the input invalid (aria-invalid + red border). */
  invalid?: boolean;
  /** id of an element describing the input (e.g. an inline error). */
  ariaDescribedBy?: string;
  onBlur?: () => void;
}

/**
 * Editorial combobox replacing native <input list> + <datalist>.
 * - Free text is always allowed; preset options are suggestions.
 * - While typing, matching options are listed first (and the first match is auto-highlighted);
 *   the remaining presets stay reachable below, so a selection never locks out other options.
 * - Enter only selects the highlighted option and never submits the surrounding form
 *   (Ctrl/⌘+Enter is left alone so forms can use it as "save").
 * - WAI-ARIA combobox semantics (role=combobox, aria-expanded/controls/activedescendant).
 */
export const ComboSelect: React.FC<ComboSelectProps> = ({
  value,
  onChange,
  options,
  placeholder,
  maxLength,
  className = '',
  inputClassName = '',
  ariaLabel,
  disabled = false,
  id,
  invalid = false,
  ariaDescribedBy,
  onBlur,
}) => {
  const reactId = useId();
  const inputId = id || `combo-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const listId = `${inputId}-listbox`;

  const [open, setOpen] = useState(false);
  /** Text typed since the list was opened (null = not typing, show presets in natural order). */
  const [query, setQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const { ordered, matchCount } = useMemo(() => {
    const q = (query ?? '').trim().toLowerCase();
    if (!q) return { ordered: options, matchCount: 0 };
    const starts: string[] = [];
    const contains: string[] = [];
    const rest: string[] = [];
    for (const opt of options) {
      const low = opt.toLowerCase();
      if (low.startsWith(q)) starts.push(opt);
      else if (low.includes(q)) contains.push(opt);
      else rest.push(opt);
    }
    return { ordered: [...starts, ...contains, ...rest], matchCount: starts.length + contains.length };
  }, [options, query]);

  const hasOptions = options.length > 0;
  const optionId = (idx: number) => `${listId}-opt-${idx}`;

  const scrollActiveIntoView = (idx: number) => {
    if (idx < 0) return;
    window.requestAnimationFrame(() => {
      document.getElementById(optionId(idx))?.scrollIntoView({ block: 'nearest' });
    });
  };

  const openList = () => {
    if (disabled || !hasOptions) return;
    if (!open) {
      setQuery(null);
      const idx = options.findIndex((opt) => opt === value);
      setActiveIndex(idx);
      scrollActiveIntoView(idx);
    }
    setOpen(true);
  };

  const closeList = () => {
    setOpen(false);
    setQuery(null);
  };

  const selectOption = (opt: string) => {
    onChange(opt);
    closeList();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;

    if (e.key === 'Enter') {
      // Let Ctrl/⌘+Enter bubble up (form-level "save" shortcut).
      if (e.ctrlKey || e.metaKey) return;
      // Plain Enter never submits the surrounding form.
      e.preventDefault();
      if (open && activeIndex >= 0 && activeIndex < ordered.length) {
        selectOption(ordered[activeIndex]);
      } else if (open) {
        closeList();
      }
      return;
    }

    if (!hasOptions) return;

    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        closeList();
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openList();
        return;
      }
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((prev) => {
        let next: number;
        if (prev < 0) next = delta > 0 ? 0 : ordered.length - 1;
        else next = (prev + delta + ordered.length) % ordered.length;
        scrollActiveIntoView(next);
        return next;
      });
      return;
    }

    if (e.key === 'Tab' && open) {
      closeList();
    }
  };

  const defaultInputCls =
    'w-full border border-[#E2DDD3] bg-[#FDFCF9] pl-3 pr-8 py-2 text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:border-[#1E3A5F] focus:bg-white focus:outline-none disabled:opacity-50';
  const baseCls = inputClassName ? `${inputClassName} pr-8` : defaultInputCls;
  const invalidCls = invalid ? ' !border-[#B91C1C]' : '';
  const expanded = open && hasOptions;
  const typed = (query ?? '').trim().length > 0;

  return (
    <div
      ref={containerRef}
      className={`relative ${className}`}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && containerRef.current?.contains(next)) return;
        if (open) closeList();
        onBlur?.();
      }}
    >
      <div className="relative flex items-center">
        <input
          id={inputId}
          type="text"
          value={value}
          disabled={disabled}
          maxLength={maxLength}
          aria-label={ariaLabel}
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={expanded && activeIndex >= 0 ? optionId(activeIndex) : undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={ariaDescribedBy}
          autoComplete="off"
          onFocus={openList}
          onClick={openList}
          onChange={(e) => {
            const next = e.target.value;
            onChange(next);
            if (!hasOptions) return;
            setQuery(next);
            setOpen(true);
            const q = next.trim().toLowerCase();
            const anyMatch = q.length > 0 && options.some((opt) => opt.toLowerCase().includes(q));
            setActiveIndex(anyMatch ? 0 : -1);
            if (anyMatch) scrollActiveIntoView(0);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className={`${baseCls}${invalidCls}`}
        />
        {hasOptions && (
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label={expanded ? '收起候选项' : '展开候选项'}
            onMouseDown={(e) => {
              // Keep focus on the input so blur does not close the list first
              e.preventDefault();
            }}
            onClick={() => {
              if (disabled) return;
              if (open) closeList();
              else openList();
            }}
            className="absolute right-0 inset-y-0 px-2 flex items-center justify-center text-[#8C857B] hover:text-[#1C1917] transition-colors disabled:opacity-40"
          >
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-150 ${open ? 'rotate-180 text-[#1E3A5F]' : ''}`}
            />
          </button>
        )}
      </div>

      {expanded && (
        <div
          id={listId}
          role="listbox"
          aria-label={ariaLabel ? `${ariaLabel}候选项` : '候选项'}
          className="absolute left-0 right-0 top-full mt-0.5 z-50 max-h-52 overflow-y-auto border border-[#D4CEC2] bg-white shadow-lg"
        >
          {typed && matchCount === 0 && (
            <div role="presentation" className="px-3 py-1.5 text-[10px] text-[#A8A29E] bg-[#FDFCF9] border-b border-[#E2DDD3]">
              无匹配预设，将使用你输入的「{value.trim()}」
            </div>
          )}
          {ordered.map((opt, idx) => {
            const isSelected = opt === value;
            const isActive = idx === activeIndex;
            const isMatch = typed && idx < matchCount;
            const isDimmed = typed && idx >= matchCount;
            return (
              <React.Fragment key={`${opt}-${idx}`}>
                {typed && idx === matchCount && matchCount > 0 && (
                  <div
                    role="presentation"
                    className="px-3 pt-1.5 pb-1 text-[10px] text-[#A8A29E] border-t border-[#E2DDD3] bg-[#FDFCF9]"
                  >
                    其他选项
                  </div>
                )}
                <div
                  id={optionId(idx)}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectOption(opt)}
                  className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer border-t border-[#F3EFE6] first:border-t-0 transition-colors ${
                    isActive
                      ? 'bg-[#E8EDF3] text-[#1C1917] outline outline-1 -outline-offset-1 outline-[#1E3A5F]/40'
                      : isSelected
                      ? 'bg-[#1E3A5F]/8 text-[#1E3A5F] font-medium'
                      : isMatch
                      ? 'bg-[#FDFBF5] text-[#1C1917]'
                      : isDimmed
                      ? 'text-[#8C857B] hover:bg-[#F8F6F1]'
                      : 'text-[#44403C] hover:bg-[#F8F6F1]'
                  }`}
                >
                  <span className="truncate">{opt}</span>
                  {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-[#1E3A5F]" />}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
};
