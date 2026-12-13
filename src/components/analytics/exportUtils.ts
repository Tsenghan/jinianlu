/**
 * Client-side export helpers for the analytics page (no dependencies, no browser storage).
 */

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  // Neutralise spreadsheet formula injection, then quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Downloads rows as a UTF-8 CSV with BOM (so Excel opens Chinese text correctly). */
export function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>) {
  const body = rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  triggerDownload(new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }), filename);
}

/** Picks the main chart surface (largest svg) inside a container. */
function findChartSvg(container: HTMLElement): SVGSVGElement | null {
  const svgs = Array.from(container.querySelectorAll<SVGSVGElement>('svg.recharts-surface, svg'));
  let best: SVGSVGElement | null = null;
  let bestArea = 0;
  for (const svg of svgs) {
    const r = svg.getBoundingClientRect();
    const area = r.width * r.height;
    if (area > bestArea) {
      best = svg;
      bestArea = area;
    }
  }
  return best;
}

function serializeSvg(svg: SVGSVGElement, width: number, height: number): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
  clone.style.fontFamily = '"IBM Plex Mono", "PingFang SC", "Microsoft YaHei", sans-serif';
  // Transparent placeholders (label anchors) would otherwise render black in some viewers.
  clone.querySelectorAll('[fill="transparent"]').forEach((el) => el.setAttribute('fill-opacity', '0'));
  return new XMLSerializer().serializeToString(clone);
}

/**
 * Exports the recharts SVG found inside `container` as a 2x PNG on a white background, with an
 * optional title. Falls back to downloading the raw SVG if canvas rendering fails.
 */
export async function exportChartPng(
  container: HTMLElement | null,
  filenameBase: string,
  title?: string
): Promise<'png' | 'svg' | 'none'> {
  if (!container) return 'none';
  const svg = findChartSvg(container);
  if (!svg) return 'none';
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const markup = serializeSvg(svg, width, height);
  const svgBlob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });

  const fallback = () => {
    triggerDownload(svgBlob, `${filenameBase}.svg`);
    return 'svg' as const;
  };

  try {
    const url = URL.createObjectURL(svgBlob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('svg image load failed'));
      el.src = url;
    });
    const scale = 2;
    const pad = 16;
    const titleH = title ? 28 : 0;
    const canvas = document.createElement('canvas');
    canvas.width = (width + pad * 2) * scale;
    canvas.height = (height + pad * 2 + titleH) * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      URL.revokeObjectURL(url);
      return fallback();
    }
    ctx.scale(scale, scale);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width + pad * 2, height + pad * 2 + titleH);
    if (title) {
      ctx.fillStyle = '#1C1917';
      ctx.font = '600 15px "PingFang SC", "Microsoft YaHei", serif';
      ctx.textBaseline = 'top';
      ctx.fillText(title, pad, pad);
    }
    ctx.drawImage(img, pad, pad + titleH, width, height);
    URL.revokeObjectURL(url);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) return fallback();
    triggerDownload(pngBlob, `${filenameBase}.png`);
    return 'png';
  } catch {
    return fallback();
  }
}
