import { useMemo, useState } from 'react';
import { Icon } from '../ui/Icon';
import { UsageChart } from './UsageChart';
import { NOT_PROVIDED, fmtDate, fmtDateTime, fmtInt, fmtKwh, fmtSigned, orNP } from './reportFormat';

const PAGE_SIZE = 15;
const PRINT_ROWS = 20;

const LEVEL_META = {
  mostly_normal: { icon: 'checkCircle', tone: 'normal' },
  some_unusual: { icon: 'info', tone: 'some' },
  frequent_unusual: { icon: 'alert', tone: 'frequent' },
};
const LEVEL_ORDER = ['mostly_normal', 'some_unusual', 'frequent_unusual'];
const LEVEL_SHORT = { mostly_normal: 'Mostly Normal', some_unusual: 'Some Unusual Patterns', frequent_unusual: 'Frequent Unusual Patterns' };

const DIRECTION_TONE = { much_higher: 'up2', higher: 'up', within: 'mid', lower: 'down', much_lower: 'down2', unknown: 'mid' };

/** Section shell with a numbered heading; `avoidBreak` keeps short sections on one printed page. */
function Section({ n, title, intro, children, lead, avoidBreak = false, className = '' }) {
  // `lead` content is printed on the same page as the heading (never orphan a heading).
  const head = (
    <>
      <h2 className="rpt-h2">
        {n !== undefined && <span className="rpt-h2-num">{n}</span>}
        {title}
      </h2>
      {intro && <p className="rpt-intro">{intro}</p>}
    </>
  );
  return (
    <section className={`rpt-section ${avoidBreak ? 'rpt-keep' : ''} ${className}`}>
      {lead ? <div className="rpt-keep">{head}{lead}</div> : head}
      {children}
    </section>
  );
}

function Field({ label, value, hint }) {
  const missing = value === NOT_PROVIDED;
  return (
    <div className="rpt-field">
      <dt>{label}</dt>
      <dd className={missing ? 'is-missing' : ''}>
        {value}
        {hint && !missing && <small>{hint}</small>}
      </dd>
    </div>
  );
}

function ConsumerInfo({ consumer, period, reportId, analysisDate }) {
  const periodText = period ? `${period.start_label} to ${period.end_label} (${fmtInt(period.days_covered)} days)` : NOT_PROVIDED;
  const isMulti = consumer.is_multi_consumer;
  return (
    <Section title="Consumer Information" avoidBreak className="rpt-consumer">
      <dl className="rpt-fields">
        <Field label="Consumer Name" value={isMulti ? 'Multiple consumers' : orNP(consumer.consumer_name)} />
        <Field
          label="Electricity Consumer Number"
          value={isMulti ? 'Multiple consumers' : orNP(consumer.consumer_number)}
          hint="Partly hidden for privacy"
        />
        <Field label="Service Connection / Meter Number" value={orNP(consumer.meter_number)} />
        <Field label="Consumer Category" value={orNP(consumer.category)} />
        {consumer.connection_type && <Field label="Connection Type" value={consumer.connection_type} />}
        <Field label="Location / Service Area" value={orNP(consumer.location)} />
        <Field label="Analysis Report ID" value={reportId ? `#${reportId}` : NOT_PROVIDED} />
        <Field label="Analysis Date and Time" value={analysisDate ? fmtDateTime(analysisDate) : NOT_PROVIDED} />
        <Field label="Electricity Usage Period" value={periodText} />
        <Field
          label="Data Source"
          value={consumer.dataset_name ? `${consumer.source_label} (${consumer.dataset_name})` : orNP(consumer.source_label)}
        />
      </dl>
      {consumer.notes?.length > 0 && (
        <ul className="rpt-notes">
          {consumer.notes.map((n) => (
            <li key={n}><Icon name="info" size={13} /> {n}</li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function SummaryCards({ cards, usage, interval }) {
  return (
    <div className="rpt-keep">
      <div className="rpt-cards">
        <div className="rpt-card">
          <span className="rpt-card-label"><Icon name="database" size={14} /> Total Electricity Records Analyzed</span>
          <strong>{fmtInt(cards.readings_analyzed)}</strong>
          <small>readings analyzed</small>
        </div>
        <div className="rpt-card is-accent">
          <span className="rpt-card-label"><Icon name="alert" size={14} /> Unusual Usage Detected</span>
          <strong>{fmtInt(cards.unusual_readings)}</strong>
          <small>{cards.unusual_readings === 1 ? 'reading showed' : 'readings showed'} unusual usage</small>
        </div>
        <div className="rpt-card">
          <span className="rpt-card-label"><Icon name="target" size={14} /> Unusual Usage Percentage</span>
          <strong>{cards.unusual_percentage}%</strong>
          <small>of readings showed unusual patterns. This is a share of readings, not of electricity wasted.</small>
        </div>
        <div className="rpt-card">
          <span className="rpt-card-label"><Icon name="activity" size={14} /> Average Electricity Consumption</span>
          <strong>{fmtKwh(cards.average_reading_kwh)} <em>kWh</em></strong>
          <small>average {cards.unit.replace('kWh ', '')}</small>
        </div>
      </div>
      {usage && (
        <dl className="rpt-usage-strip">
          <div><dt>Total recorded use</dt><dd>{fmtKwh(usage.total_kwh)} kWh</dd></div>
          {usage.average_per_day_kwh !== null && usage.average_per_day_kwh !== undefined && (
            <div><dt>Average per day</dt><dd>{fmtKwh(usage.average_per_day_kwh)} kWh</dd></div>
          )}
          <div>
            <dt>Highest single reading</dt>
            <dd>{fmtKwh(usage.peak_reading_kwh)} kWh <small>{fmtDateTime(usage.peak_reading_at)}</small></dd>
          </div>
          <div><dt>Lowest single reading</dt><dd>{fmtKwh(usage.minimum_reading_kwh)} kWh</dd></div>
          <div><dt>Reading interval</dt><dd>{interval.name ? interval.name[0].toUpperCase() + interval.name.slice(1) : 'Irregular / not confirmed'}</dd></div>
        </dl>
      )}
    </div>
  );
}

function Assessment({ assessment }) {
  const meta = LEVEL_META[assessment.level] || LEVEL_META.some_unusual;
  return (
    <Section n={1} title="Electricity Usage Assessment">
      <div className={`rpt-assess rpt-keep tone-${meta.tone}`}>
        <div className="rpt-assess-head">
          <span className="rpt-assess-icon"><Icon name={meta.icon} size={22} /></span>
          <div>
            <span className="rpt-assess-kicker">Overall result</span>
            <strong className="rpt-assess-title">{assessment.title}</strong>
          </div>
        </div>
        <ol className="rpt-scale" aria-label="Assessment scale">
          {LEVEL_ORDER.map((l) => (
            <li key={l} className={l === assessment.level ? 'is-current' : ''} aria-current={l === assessment.level ? 'true' : undefined}>
              {LEVEL_SHORT[l]}
            </li>
          ))}
        </ol>
        <p className="rpt-assess-text">{assessment.summary}</p>
        <p className="rpt-assess-basis">
          <strong>How this result was decided:</strong> {assessment.basis} {assessment.note}
        </p>
      </div>
    </Section>
  );
}

function WhenBreakdown({ when }) {
  const tod = when.time_of_day || [];
  const months = (when.months || []).filter((m) => m.readings > 0);
  const todMax = Math.max(1, ...tod.map((t) => t.share_pct));
  const monMax = Math.max(1, ...months.map((m) => m.unusual));
  if (!tod.length && !months.length) return null;
  return (
    <div className="rpt-when rpt-keep">
      {tod.length > 0 && (
        <div>
          <h3 className="rpt-h3">Time of day</h3>
          <table className="rpt-bars-table">
            <caption className="sr-only">Unusual readings by time of day</caption>
            <tbody>
              {tod.map((t) => (
                <tr key={t.key}>
                  <th scope="row">{t.label}<small>{t.span}</small></th>
                  <td className="rpt-bar-cell">
                    <span className="rpt-hbar" style={{ width: `${(t.share_pct / todMax) * 100}%` }} />
                  </td>
                  <td className="rpt-num">{fmtInt(t.unusual)} <small>({t.share_pct}% of readings)</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {months.length > 0 && months.length <= 24 && (
        <div>
          <h3 className="rpt-h3">Month</h3>
          <div className="rpt-months" role="table" aria-label="Unusual readings by month">
            {months.map((m) => (
              <div key={m.month} className="rpt-month" role="row" title={`${m.label}: ${m.unusual} unusual of ${m.readings} readings (${m.share_pct}%)`}>
                <span className="rpt-month-val" role="cell">{fmtInt(m.unusual)}</span>
                <span className="rpt-month-track" aria-hidden="true">
                  <span className="rpt-vbar" style={{ height: `${(m.unusual / monMax) * 100}%` }} />
                </span>
                <span className="rpt-month-lbl" role="rowheader">{m.label.slice(0, 3)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Comparison({ comparison }) {
  const max = Math.max(1, comparison.flagged_total);
  return (
    <div className="rpt-compare">
      {comparison.groups.map((g) => (
        <div key={g.key} className={`rpt-compare-row lvl-${g.methods}`}>
          <span className="rpt-compare-count">{fmtInt(g.count)}</span>
          <div className="rpt-compare-body">
            <p>{g.text}</p>
            <span className="rpt-compare-track" aria-hidden="true">
              <span style={{ width: `${(g.count / max) * 100}%` }} />
            </span>
          </div>
          <span className="rpt-compare-pct">{g.share_of_unusual_pct}% <small>of unusual readings</small></span>
        </div>
      ))}
      <p className="rpt-explain">{comparison.explanation}</p>
      {!comparison.consistent && (
        <p className="rpt-explain">Note: the method comparison totals do not exactly match the unusual-reading count recorded for this analysis.</p>
      )}
    </div>
  );
}

function ReadingRow({ r, compact }) {
  return (
    <tr>
      <td className="rpt-nowrap">{fmtDateTime(r.timestamp)}</td>
      <td className="rpt-num">{fmtKwh(r.consumption_kwh)} kWh</td>
      <td className="rpt-num">
        {r.usual_kwh !== null ? (
          <>
            {fmtKwh(r.usual_kwh)} kWh
            <small>{fmtKwh(r.usual_low_kwh)}–{fmtKwh(r.usual_high_kwh)}</small>
          </>
        ) : '-'}
      </td>
      <td className={`rpt-num rpt-diff tone-${DIRECTION_TONE[r.direction] || 'mid'}`}>
        {r.difference_kwh !== null ? (
          <>
            {fmtSigned(r.difference_kwh)} kWh
            {r.difference_pct !== null && <small>{fmtSigned(r.difference_pct, (v) => v.toFixed(0))}%</small>}
          </>
        ) : '-'}
      </td>
      <td className="rpt-num" title={r.methods.join(', ')}>{r.methods_count}</td>
      <td>{compact ? r.observation.replace(' for this time of day', '') : r.observation}</td>
    </tr>
  );
}

function ReadingsTable({ rows, caption, compact = false }) {
  return (
    <div className="rpt-table-wrap">
      <table className="rpt-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Date and time</th>
            <th scope="col" className="rpt-num">Recorded</th>
            <th scope="col" className="rpt-num">Usual <small>(range)</small></th>
            <th scope="col" className="rpt-num">Difference</th>
            <th scope="col" className="rpt-num">Methods</th>
            <th scope="col">Observation{compact && <small> (vs. same time of day)</small>}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => <ReadingRow key={r.timestamp} r={r} compact={compact} />)}
        </tbody>
      </table>
    </div>
  );
}

const notability = (a, b) =>
  b.methods_count - a.methods_count || Math.abs(b.difference_pct ?? 0) - Math.abs(a.difference_pct ?? 0) || a.timestamp.localeCompare(b.timestamp);

const SORTS = {
  date: { label: 'Date (earliest first)', fn: (a, b) => a.timestamp.localeCompare(b.timestamp) },
  notable: { label: 'Most notable first', fn: notability },
  difference: { label: 'Largest difference first', fn: (a, b) => Math.abs(b.difference_kwh ?? 0) - Math.abs(a.difference_kwh ?? 0) },
};

function UnusualDetails({ readings, differences, note, methodsCount }) {
  const [sort, setSort] = useState('date');
  const [page, setPage] = useState(0);
  const sorted = useMemo(() => [...readings].sort(SORTS[sort].fn), [readings, sort]);
  const printRows = useMemo(() => [...readings].sort(notability).slice(0, PRINT_ROWS), [readings]);
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const shown = sorted.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);
  const from = sorted.length ? current * PAGE_SIZE + 1 : 0;
  const to = current * PAGE_SIZE + shown.length;

  const chips = [
    { key: 'much_higher', label: 'Much higher than usual (2× or more)' },
    { key: 'higher', label: 'Higher than usual' },
    { key: 'within', label: 'Within usual range, out of step with nearby readings' },
    { key: 'lower', label: 'Lower than usual' },
    { key: 'much_lower', label: 'Much lower than usual (half or less)' },
    { key: 'unknown', label: 'Not enough normal readings to compare' },
  ].filter((c) => differences[c.key] > 0);

  return (
    <>
      {chips.length > 0 && (
        <ul className="rpt-chips rpt-keep" aria-label="How far the unusual readings differed">
          {chips.map((c) => (
            <li key={c.key} className={`tone-${DIRECTION_TONE[c.key]}`}>
              <strong>{fmtInt(differences[c.key])}</strong> {c.label}
            </li>
          ))}
        </ul>
      )}
      <p className="rpt-explain">
        {note ? `${note} ` : ''}
        “Methods” shows how many of the {methodsCount} analysis {methodsCount === 1 ? 'method' : 'methods'} identified the reading as unusual.
      </p>

      {/* Interactive, paginated full list (screen only) */}
      <div className="no-print">
        <div className="rpt-table-tools">
          <label>
            Sort by{' '}
            <select value={sort} onChange={(e) => { setSort(e.target.value); setPage(0); }}>
              {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
            </select>
          </label>
          <span className="rpt-muted" aria-live="polite">Showing {fmtInt(from)}–{fmtInt(to)} of {fmtInt(sorted.length)} unusual readings</span>
        </div>
        <ReadingsTable rows={shown} caption="Unusual readings" />
        {pages > 1 && (
          <div className="rpt-pager">
            <button type="button" className="btn-ghost btn-sm" onClick={() => setPage(current - 1)} disabled={current === 0}>
              <Icon name="chevronLeft" size={14} /> Previous
            </button>
            <span>Page {current + 1} of {pages}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setPage(current + 1)} disabled={current >= pages - 1}>
              Next <Icon name="chevronRight" size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Printed list: the most notable readings, with an explicit note if it is not complete */}
      <div className="print-only">
        <p className="rpt-explain">
          {readings.length > PRINT_ROWS
            ? `This printed report lists the ${PRINT_ROWS} most notable of the ${fmtInt(readings.length)} unusual readings (identified by the most methods, then the largest difference from usual). The complete list is available on the Reports page in ECAD.`
            : `All ${fmtInt(readings.length)} unusual readings are listed below.`}
        </p>
        <ReadingsTable rows={printRows} caption="Most notable unusual readings" compact={methodsCount > 0 && readings.some((r) => r.observation.includes('time of day'))} />
      </div>
    </>
  );
}

function Methods({ methods, note }) {
  return (
    <>
      <div className="rpt-methods">
        {methods.map((m) => (
          <div key={m.key} className="rpt-method">
            <strong>{m.label}</strong>
            <p>{m.explanation}</p>
            <small>
              {m.readings_identified !== null && m.readings_identified !== undefined
                ? `Readings identified as unusual: ${fmtInt(m.readings_identified)}`
                : ''}
              <span className="rpt-tech">Technical name: {m.technical_name}</span>
            </small>
          </div>
        ))}
      </div>
      <p className="rpt-explain">{note}</p>
    </>
  );
}

/**
 * Consumer-friendly Electricity Consumption Analysis Report.
 * Renders `content.consumer_report` produced by the backend; all values are
 * taken from the stored analysis.
 */
export function ConsumerReport({ content, report }) {
  const cr = content.consumer_report;
  if (!cr) {
    return <p className="rpt-muted">This analysis has no stored results, so a consumer report cannot be produced.</p>;
  }

  const hasUnusual = cr.cards.unusual_readings > 0;
  let n = 1;
  const next = () => ++n; // section numbers after the assessment (1)

  return (
    <article className="rpt-doc" aria-label="Electricity Consumption Analysis Report">
      {report?.id && (
        <style>{`@page ecad-report { @top-right { content: "Report #${Number(report.id)}"; font-size: 8pt; color: #5b6577; } }`}</style>
      )}

      <header className="rpt-header">
        <div className="rpt-brand">
          <span className="rpt-logo" aria-hidden="true"><Icon name="bolt" size={18} /></span>
          <div>
            <span className="rpt-brand-name">ECAD</span>
            <span className="rpt-brand-sub">Electricity Consumption Anomaly Detection</span>
          </div>
        </div>
        <div className="rpt-title-block">
          <h1>Electricity Consumption Analysis Report</h1>
          <p>
            {cr.period ? `Usage period: ${cr.period.start_label} – ${cr.period.end_label}` : 'Usage period: Not Provided'}
          </p>
        </div>
        <dl className="rpt-header-meta">
          <div><dt>Report ID</dt><dd>{report?.id ? `#${report.id}` : NOT_PROVIDED}</dd></div>
          <div><dt>Analysis ID</dt><dd>#{content.identification?.analysis_id}</dd></div>
          <div><dt>Generated</dt><dd>{report?.created_at ? fmtDateTime(report.created_at) : NOT_PROVIDED}</dd></div>
        </dl>
      </header>

      <ConsumerInfo consumer={cr.consumer} period={cr.period} reportId={report?.id} analysisDate={content.analysis_date} />

      <SummaryCards cards={cr.cards} usage={cr.usage} interval={cr.interval} />

      <Assessment assessment={cr.assessment} />

      <Section n={next()} title="What We Found" avoidBreak>
        <ul className="rpt-findings">
          {cr.findings.map((f) => <li key={f}>{f}</li>)}
        </ul>
      </Section>

      {cr.usage_series && (
        <Section
          n={next()}
          title="Electricity Usage Over Time"
          intro={`Electricity used per ${cr.usage_series.granularity}, with the number of unusual readings in each ${cr.usage_series.granularity} shown underneath. Totals are added up from the recorded readings; hover over the chart for details.`}
          lead={<UsageChart series={cr.usage_series} topDays={cr.when?.top_days} />}
        >
          {hasUnusual && <WhenBreakdown when={cr.when} />}
        </Section>
      )}

      {cr.comparison && hasUnusual && (
        <Section
          n={next()}
          title="How the Analysis Methods Compared"
          intro="Each unusual reading is counted once, in the group matching how many methods identified it."
          avoidBreak
        >
          <Comparison comparison={cr.comparison} />
        </Section>
      )}

      {hasUnusual && (
        <Section n={next()} title="Unusual Usage Details" className="rpt-details">
          <UnusualDetails
            readings={cr.unusual_readings}
            differences={cr.differences}
            note={cr.usual_range_note}
            methodsCount={cr.methods.length}
          />
        </Section>
      )}

      <Section n={next()} title="Recommended Next Steps" avoidBreak>
        <ol className="rpt-steps">
          {cr.recommendations.map((r) => <li key={r}>{r}</li>)}
        </ol>
      </Section>

      {cr.methods.length > 0 && (
        <Section n={next()} title="Analysis Methods Used" avoidBreak>
          <Methods methods={cr.methods} note={cr.methods_note} />
        </Section>
      )}

      <footer className="rpt-disclaimer rpt-keep">
        <p><Icon name="info" size={15} /> <span>{cr.disclaimer}</span></p>
        <p className="rpt-source">{cr.data_source_note}</p>
        <p className="rpt-generated">
          Generated by ECAD{report?.created_at ? ` on ${fmtDate(report.created_at)}` : ''}
          {report?.id ? ` · Report #${report.id}` : ''} · Analysis #{content.identification?.analysis_id}
        </p>
      </footer>
    </article>
  );
}

export default ConsumerReport;
