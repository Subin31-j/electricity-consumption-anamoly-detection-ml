import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/ui/Icon';
import { Modal } from '../components/ui/Modal';
import { StatusBadge } from '../components/ui/Badge';
import { PageHeader } from '../components/ui/PageHeader';
import { Loading, EmptyState, ErrorState } from '../components/ui/States';
import { ConsumerReport } from '../components/report/ConsumerReport';
import { apiError, formatDateTime, sourceLabel } from '../utils/format';
import * as analysisService from '../services/analysisService';

const reportFilename = (detail) =>
  `ECAD-Electricity-Report-${detail.report.id}-Analysis-${detail.report.analysis_id}.pdf`;

/**
 * Reports overview. Lists the user's analyses; generating a report creates it
 * on the backend (POST /api/analysis/{id}/report) and loads its content.
 * The report itself is the consumer-friendly document (ConsumerReport);
 * technical model details stay on the Analysis Results page.
 * Deletion is not offered because the API does not expose a delete endpoint.
 */
export default function ReportsPage() {
  const [history, setHistory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState(null);
  const [reports, setReports] = useState({}); // analysisId -> { report, content }
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setHistory(await analysisService.getHistory());
    } catch (err) {
      setLoadError(apiError(err, 'Could not load analyses.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /** Generate (once per session per analysis) and return the report detail. */
  const ensureReport = async (analysisId) => {
    if (reports[analysisId]) return reports[analysisId];
    const report = await analysisService.createReport(analysisId);
    const detail = await analysisService.getReport(report.id);
    setReports((r) => ({ ...r, [analysisId]: detail }));
    return detail;
  };

  const openReport = async (analysisId) => {
    setError('');
    setBusyId(analysisId);
    try {
      await ensureReport(analysisId);
      setSelected(analysisId);
    } catch (err) {
      setError(apiError(err, 'Could not generate report.'));
    } finally {
      setBusyId(null);
    }
  };

  // PDF download works from the rendered report, so a card-level download
  // opens the report first and downloads once it is on screen.
  const [downloading, setDownloading] = useState(false);
  const [pendingDownload, setPendingDownload] = useState(null);
  const bodyRef = useRef(null);

  const savePdf = useCallback(async (detail) => {
    const doc = bodyRef.current?.querySelector('.rpt-doc');
    setError('');
    setDownloading(true);
    try {
      const { downloadReportPdf } = await import('../components/report/exportReportPdf');
      await downloadReportPdf(doc, { filename: reportFilename(detail), reportId: detail.report.id });
    } catch {
      setError('Could not create the PDF. You can still use Print / Save PDF.');
    } finally {
      setDownloading(false);
    }
  }, []);

  const download = async (analysisId) => {
    setError('');
    setBusyId(analysisId);
    try {
      await ensureReport(analysisId);
      setSelected(analysisId);
      setPendingDownload(analysisId);
    } catch (err) {
      setError(apiError(err, 'Could not download report.'));
    } finally {
      setBusyId(null);
    }
  };

  useEffect(() => {
    if (!pendingDownload || selected !== pendingDownload || !reports[pendingDownload]) return undefined;
    // Wait one frame so the portalled report has been laid out.
    const id = requestAnimationFrame(() => {
      setPendingDownload(null);
      savePdf(reports[pendingDownload]);
    });
    return () => cancelAnimationFrame(id);
  }, [pendingDownload, selected, reports, savePdf]);

  if (loading) return <div className="page"><Loading variant="cards" /></div>;
  if (loadError) return <div className="page"><ErrorState title="Unable to load reports" message={loadError} onRetry={load} /></div>;

  const items = history?.items || [];
  const current = selected ? reports[selected] : null;
  const content = current?.content;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Insights"
        eyebrowIcon="report"
        title="Reports"
        subtitle="Create an easy-to-read electricity consumption report for any analysis, then view, print or save it as a PDF."
      />

      {error && (
        <div className="alert alert-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{error}</span>
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState
          title="No analyses"
          message="Run an analysis to generate a report."
          action={<Link className="btn-primary" to="/consumption"><Icon name="zap" size={16} /> Analyze Consumption</Link>}
        />
      ) : (
        <div className="report-grid">
          {items.map((a) => {
            const generated = reports[a.id];
            const busy = busyId === a.id;
            const rate = a.record_count ? ((a.anomaly_count / a.record_count) * 100).toFixed(1) : '0.0';
            return (
              <article key={a.id} className="report-card">
                <div className="report-doc" aria-hidden="true">
                  <span className="report-doc-fold" />
                  <span className="report-doc-line w80" />
                  <span className="report-doc-line w60" />
                  <span className="report-doc-bars">
                    <i style={{ height: '40%' }} />
                    <i style={{ height: '70%' }} />
                    <i style={{ height: '55%' }} />
                    <i className="is-anomaly" style={{ height: '90%' }} />
                  </span>
                </div>
                <div className="report-body">
                  <div className="report-title-row">
                    <h3>Consumption Report · Analysis #{a.id}</h3>
                    <StatusBadge status={a.status} />
                  </div>
                  <dl className="report-meta">
                    <div><dt>Source</dt><dd>{a.consumer_id ? 'Consumer profile' : a.dataset_id ? 'Uploaded data' : sourceLabel(a)}</dd></div>
                    <div><dt>Analysed</dt><dd>{formatDateTime(a.created_at)}</dd></div>
                    <div><dt>Readings</dt><dd>{a.record_count.toLocaleString()}</dd></div>
                    <div><dt>Unusual</dt><dd className="text-anomaly">{a.anomaly_count.toLocaleString()}</dd></div>
                    <div><dt>Unusual %</dt><dd>{rate}%</dd></div>
                  </dl>
                  {generated && (
                    <p className="report-generated">
                      <Icon name="checkCircle" size={13} /> Report #{generated.report.id} created {formatDateTime(generated.report.created_at)}
                    </p>
                  )}
                  <div className="report-actions">
                    <button className="btn-primary btn-sm" type="button" onClick={() => openReport(a.id)} disabled={busy}>
                      {busy ? <span className="btn-spinner" aria-hidden="true" /> : <Icon name="eye" size={14} />}
                      {generated ? 'View report' : 'Generate & view'}
                    </button>
                    <button className="btn-ghost btn-sm" type="button" onClick={() => download(a.id)} disabled={busy || downloading}>
                      <Icon name="download" size={14} /> Download
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal
        open={!!content}
        size="xl"
        portal
        className="report-modal"
        title={current?.report ? `Report #${current.report.id} · Analysis #${selected}` : `Analysis #${selected}`}
        onClose={() => setSelected(null)}
        footer={
          <>
            <span className="report-modal-hint">Download saves the report as an A4 PDF file.</span>
            <button className="btn-ghost" type="button" onClick={() => window.print()}>
              <Icon name="printer" size={15} /> Print
            </button>
            <button className="btn-ghost" type="button" onClick={() => savePdf(current)} disabled={downloading} aria-busy={downloading}>
              {downloading ? <span className="btn-spinner" aria-hidden="true" /> : <Icon name="download" size={15} />}
              {downloading ? 'Preparing PDF...' : 'Download'}
            </button>
            <button className="btn-primary" type="button" onClick={() => setSelected(null)}>
              Close
            </button>
          </>
        }
      >
        <div ref={bodyRef}>{content && <ConsumerReport content={content} report={current.report} />}</div>
      </Modal>
    </div>
  );
}
