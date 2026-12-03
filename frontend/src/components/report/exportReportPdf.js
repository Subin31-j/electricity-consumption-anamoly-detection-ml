/**
 * Download the consumer report as an A4 portrait PDF file.
 *
 * An offscreen copy of the report is rendered in "export" mode (same content
 * as the printed version), rasterised with html2canvas-pro, and sliced into
 * pages only at safe boundaries so sections, table rows, cards and the chart
 * are never cut in half. Libraries are loaded on demand to keep the main
 * bundle small.
 */

const PAGE = { w: 210, h: 297 };                       // A4, mm
const MARGIN = { top: 14, bottom: 14, x: 12 };         // mm
const CONTENT_W_MM = PAGE.w - MARGIN.x * 2;
const CONTENT_H_MM = PAGE.h - MARGIN.top - MARGIN.bottom;
const RENDER_W_PX = 760;                               // layout width of the export copy
const MAX_CANVAS_PX = 16000;

// Elements that must never be split across pages.
const KEEP_SELECTOR = [
  '.rpt-keep', '.rpt-header', '.rpt-chart', '.rpt-card', '.rpt-field', '.rpt-findings li',
  '.rpt-steps li', '.rpt-compare-row', '.rpt-method', '.rpt-table thead', '.rpt-table tr',
  '.rpt-disclaimer', '.rpt-explain', '.rpt-intro', '.rpt-chips',
].join(',');

// SVG presentation properties copied inline so the chart keeps its styling
// when html2canvas serialises the SVG.
const SVG_PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-linejoin', 'opacity', 'font-size', 'font-family', 'font-weight'];

function inlineSvgStyles(source, target) {
  const src = source.querySelectorAll('svg, svg *');
  const dst = target.querySelectorAll('svg, svg *');
  src.forEach((el, i) => {
    const cs = window.getComputedStyle(el);
    SVG_PROPS.forEach((p) => dst[i]?.style.setProperty(p, cs.getPropertyValue(p)));
  });
}

/** Allowed cut positions (px, relative to the doc) that do not fall inside a kept block. */
function computeBreaks(doc) {
  const base = doc.getBoundingClientRect().top;
  const keeps = [];
  const candidates = new Set();
  doc.querySelectorAll(KEEP_SELECTOR).forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.height) return;
    keeps.push([r.top - base, r.bottom - base]);
    candidates.add(Math.round(r.top - base));
    candidates.add(Math.round(r.bottom - base));
  });
  // A heading must stay with the start of what follows it.
  doc.querySelectorAll('.rpt-h2, .rpt-h3').forEach((h) => {
    const r = h.getBoundingClientRect();
    keeps.push([r.top - base, r.bottom - base + 48]);
    candidates.add(Math.round(r.top - base));
  });
  return [...candidates]
    .filter((y) => y > 0 && !keeps.some(([a, b]) => y > a + 1 && y < b - 1))
    .sort((a, b) => a - b);
}

function paginate(breaks, totalH, pageH) {
  const cuts = [];
  let start = 0;
  while (start < totalH - 1) {
    const limit = start + pageH;
    if (limit >= totalH) {
      cuts.push([start, totalH]);
      break;
    }
    const fit = breaks.filter((y) => y > start + pageH * 0.3 && y <= limit);
    const end = fit.length ? fit[fit.length - 1] : limit; // fall back to a hard cut only if nothing fits
    cuts.push([start, end]);
    start = end;
  }
  return cuts;
}

export async function downloadReportPdf(sourceDoc, { filename, reportId } = {}) {
  if (!sourceDoc) throw new Error('Report is not available to download.');
  const [{ jsPDF }, { default: html2canvas }] = await Promise.all([import('jspdf'), import('html2canvas-pro')]);

  // Offscreen export copy at a fixed A4-proportioned width.
  const host = document.createElement('div');
  host.className = 'rpt-export-host';
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = `position:absolute;left:-20000px;top:0;width:${RENDER_W_PX}px;background:#fff;`;
  const doc = sourceDoc.cloneNode(true);
  doc.classList.add('rpt-export');
  host.appendChild(doc);
  document.body.appendChild(host);

  try {
    inlineSvgStyles(sourceDoc, doc);
    if (document.fonts?.ready) await document.fonts.ready;

    const totalH = Math.ceil(doc.getBoundingClientRect().height);
    const scale = Math.min(2, MAX_CANVAS_PX / totalH);
    const breaks = computeBreaks(doc);
    const pxPerMm = RENDER_W_PX / CONTENT_W_MM;
    const pageHpx = Math.floor(CONTENT_H_MM * pxPerMm);

    const canvas = await html2canvas(doc, {
      scale,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
      width: RENDER_W_PX,
      windowWidth: RENDER_W_PX,
    });

    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    const pages = paginate(breaks, totalH, pageHpx);
    const slice = document.createElement('canvas');
    const ctx = slice.getContext('2d');

    pages.forEach(([y0, y1], i) => {
      if (i > 0) pdf.addPage();
      const sy = Math.round(y0 * scale);
      const sh = Math.max(1, Math.round((y1 - y0) * scale));
      slice.width = canvas.width;
      slice.height = sh;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, slice.width, slice.height);
      ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, canvas.width, sh);
      pdf.addImage(slice.toDataURL('image/jpeg', 0.93), 'JPEG', MARGIN.x, MARGIN.top, CONTENT_W_MM, (y1 - y0) / pxPerMm);

      // Running header / footer
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.setTextColor(91, 101, 119);
      pdf.text('ECAD - Electricity Consumption Analysis Report', MARGIN.x, 8);
      if (reportId) pdf.text(`Report #${reportId}`, PAGE.w - MARGIN.x, 8, { align: 'right' });
      pdf.text('Unusual readings are not proof of theft, faults or wastage.', MARGIN.x, PAGE.h - 7);
      pdf.text(`Page ${i + 1} of ${pages.length}`, PAGE.w - MARGIN.x, PAGE.h - 7, { align: 'right' });
    });

    pdf.setProperties({ title: 'Electricity Consumption Analysis Report', creator: 'ECAD' });
    pdf.save(filename || 'ECAD-Report.pdf');
  } finally {
    host.remove();
  }
}

export default downloadReportPdf;
