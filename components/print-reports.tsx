'use client';

import { useEffect, useState } from 'react';
import { api, money, type PrintSettings } from '../lib/print-client';
import { useLanguage } from '../lib/language';

const periods = { week: 'This week', month: 'This month', year: 'This year', custom: 'Custom dates' } as const;
type Period = keyof typeof periods;
type Filter = { period: Period; start?: string; end?: string; page: number };
type Report = {
  start: string;
  end: string;
  page: number;
  pageCount: number;
  documents: number;
  printedPages: number;
  income: string;
  items: {
    code: string;
    name: string;
    completedAt: string;
    printedPages: number;
    charge: string;
    settings: PrintSettings;
    paper: string;
  }[];
};

export function PrintReports() {
  const { t, language, digits, errorText } = useLanguage();
  const [period, setPeriod] = useState<Period>('month');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [filter, setFilter] = useState<Filter>({ period: 'month', page: 1 });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const query = new URLSearchParams({ period: filter.period, page: String(filter.page) });
    if (filter.period === 'custom' && filter.start && filter.end) {
      query.set('start', filter.start);
      query.set('end', filter.end);
    }
    async function load() {
      try {
        const next = await api<Report>(`profile/reports?${query}`);
        if (!stopped) {
          setReport(next);
          setError('');
        }
      } catch (error) {
        if (!stopped) setError((error as Error).message);
      } finally {
        if (!stopped) timer = setTimeout(load, 15000);
      }
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [filter]);

  function apply(next: Filter) {
    setReport(null);
    setError('');
    setFilter(next);
  }

  function selectPeriod(next: Period) {
    setPeriod(next);
    if (next !== 'custom') {
      apply({ period: next, page: 1 });
    } else {
      setStart(report?.start ?? '');
      setEnd(report?.end ?? '');
    }
  }

  const locale = language === 'bn' ? 'bn-BD' : 'en-BD';
  const date = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' });
  const finished = new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' });

  return <section className="report-card" aria-labelledby="print-reports-heading">
    <h2 id="print-reports-heading">{t('Print reports')}</h2>
    <form className="report-filters" onSubmit={event => {
      event.preventDefault();
      apply({ period: 'custom', start, end, page: 1 });
    }}>
      <label>{t('Period')}
        <select value={period} onChange={event => selectPeriod(event.target.value as Period)}>
          {Object.entries(periods).map(([value, label]) => <option value={value} key={value}>{t(label)}</option>)}
        </select>
      </label>
      {period === 'custom' && <>
        <label>{t('Start date')}<input type="date" value={start} max={end || undefined} required onChange={event => setStart(event.target.value)} /></label>
        <label>{t('End date')}<input type="date" value={end} min={start || undefined} required onChange={event => setEnd(event.target.value)} /></label>
        <button className="secondary" type="submit">{t('Apply dates')}</button>
      </>}
    </form>
    {error && <p className="alert" role="alert">{errorText(error)}</p>}
    {!report && !error && <p className="muted" role="status">{t('Loading print report…')}</p>}
    {report && <>
      <p className="muted">{date.format(new Date(report.start))} – {date.format(new Date(report.end))} · {t('Bangladesh time')}</p>
      <dl className="report-totals">
        <div><dt>{t('Documents printed')}</dt><dd>{digits(report.documents)}</dd></div>
        <div><dt>{t('Pages printed')}</dt><dd>{digits(report.printedPages)}</dd></div>
        <div><dt>{t('Print income')}</dt><dd>{money(Number(report.income), language)}</dd></div>
      </dl>
      <p className="muted">{t('Income is based on the charges for completed prints.')}</p>
      {report.items.length ? <>
        <div className="report-table-wrap" tabIndex={0} role="region" aria-label={t('Completed documents')}>
          <table className="report-table">
            <thead><tr>
              {['Document', 'Completed at', 'Print settings', 'Pages printed', 'Charge'].map(label => <th scope="col" key={label}>{t(label)}</th>)}
            </tr></thead>
            <tbody>{report.items.map(item => <tr key={item.code}>
              <th scope="row"><strong>{t('Serial number {code}', { code: item.code })}</strong><span>{item.name}</span></th>
              <td><time dateTime={item.completedAt}>{finished.format(new Date(item.completedAt))}</time></td>
              <td>
                {t(item.paper)} · {t(item.settings.colour === 'bw' ? 'Black & white' : 'Colour')} · {t(item.settings.sides === 'single' ? 'Single sided' : 'Double sided')}
                <span>{item.settings.range === 'all' ? t('All pages') : t('Page range {range}', { range: digits(item.settings.range) })} · {t(item.settings.copies === 1 ? '{count} copy' : '{count} copies', { count: item.settings.copies })}</span>
              </td>
              <td>{digits(item.printedPages)}</td>
              <td>{money(Number(item.charge), language)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {report.pageCount > 1 && <div className="report-pagination">
          <button type="button" className="secondary" disabled={report.page <= 1} onClick={() => apply({ ...filter, page: report.page - 1 })}>{t('Previous page')}</button>
          <span>{t('Page {page} of {count}', { page: report.page, count: report.pageCount })}</span>
          <button type="button" className="secondary" disabled={report.page >= report.pageCount} onClick={() => apply({ ...filter, page: report.page + 1 })}>{t('Next page')}</button>
        </div>}
      </> : <p className="report-empty">{t('No completed prints in this period.')}</p>}
    </>}
  </section>;
}
