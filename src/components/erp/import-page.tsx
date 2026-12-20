'use client';

import { ChangeEvent, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { inferRouterOutputs } from '@trpc/server';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { hasPermission } from '@/core/permissions';
import { importKinds, importTemplate, MAX_IMPORT_ROWS, type ImportKind, type ImportKindName } from '@/modules/imports/kinds';
import type { AppRouter } from '@/server/trpc/root';
import { PageHeader, PrimaryButton, SecondaryButton, TextLink } from './page-primitives';
import { decodeSpreadsheet, packFile } from './spreadsheet-file';
import { formatMoney } from './utils';

type Report = Omit<inferRouterOutputs<AppRouter>['imports']['customers']['check'], 'idempotencyKey'>;

const PROBLEMS_PER_PAGE = 50;
const kindNames = Object.keys(importKinds) as ImportKindName[];

/** "1 customer" or "120 customers". */
const counted = (count: number, { noun: [one, many] }: ImportKind) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

function downloadTemplate(name: ImportKindName) {
  // Where a comma is the decimal sign, spreadsheets expect semicolons between the columns.
  const separator = (1.5).toLocaleString().includes(',') ? ';' : ',';
  const url = URL.createObjectURL(new Blob([importTemplate(importKinds[name], separator)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${importKinds[name].noun[1].replaceAll(' ', '-')}-template.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

const headCell = 'px-4 py-2 text-left text-xs font-bold uppercase tracking-wide text-slate-500';
const bodyCell = 'border-t border-slate-100 px-4 py-2 align-top';

function Columns({ kind }: { kind: ImportKind }) {
  return (
    <details className="mt-4 rounded-xl border border-slate-200">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-800">What goes into each column</summary>
      <div className="overflow-x-auto border-t border-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50"><tr><th scope="col" className={headCell}>Column</th><th scope="col" className={headCell}>Example</th><th scope="col" className={headCell}>Notes</th></tr></thead>
          <tbody>
            {kind.columns.map(({ field, label, required, help, example }) => (
              <tr key={field}>
                <td className={`${bodyCell} whitespace-nowrap font-medium text-slate-900`}>{label}{required ? <span className="text-rose-600"> *</span> : null}</td>
                <td className={`${bodyCell} whitespace-nowrap text-slate-600`}>{example}</td>
                <td className={`${bodyCell} min-w-48 text-slate-600`}>{help}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Problems({ report }: { report: Report }) {
  const [page, setPage] = useState(1);
  const { problems, problemCount } = report;
  const pages = Math.ceil(problems.length / PROBLEMS_PER_PAGE);
  return (
    <section aria-label="Problems" className="mt-5 overflow-hidden rounded-xl border border-rose-200">
      <div className="bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-900" role="alert">
        <p className="font-semibold">{problemCount === 1 ? '1 problem' : `${problemCount.toLocaleString()} problems`} to solve. Nothing has been imported.</p>
        <p>Correct them in your spreadsheet, then check the file again. The row numbers are those of the spreadsheet.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50"><tr><th scope="col" className={headCell}>Row</th><th scope="col" className={headCell}>Column</th><th scope="col" className={headCell}>Problem</th></tr></thead>
          <tbody>
            {problems.slice((page - 1) * PROBLEMS_PER_PAGE, page * PROBLEMS_PER_PAGE).map((problem, index) => (
              <tr key={index}>
                <td className={`${bodyCell} whitespace-nowrap font-semibold tabular-nums text-slate-900`}>{problem.row ?? 'File'}</td>
                <td className={`${bodyCell} whitespace-nowrap text-slate-600`}>{problem.column ?? ''}</td>
                <td className={`${bodyCell} min-w-64 text-slate-900`}>{problem.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 ? (
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3">
          <p className="text-sm text-slate-500">Page {page} of {pages}</p>
          <div className="flex gap-2">
            <SecondaryButton disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</SecondaryButton>
            <SecondaryButton disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</SecondaryButton>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** The first rows as they were read, so that people see whether every column arrived where it should. */
function Preview({ preview: { columns, rows } }: { preview: Report['preview'] }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full text-sm" aria-label="First rows">
        <thead className="bg-slate-50"><tr>{columns.map((column) => <th key={column} scope="col" className={`${headCell} whitespace-nowrap`}>{column}</th>)}</tr></thead>
        <tbody>
          {rows.map((cells, row) => (
            <tr key={row}>{cells.map((cell, index) => <td key={index} className={`${bodyCell} max-w-64 truncate whitespace-nowrap text-slate-700`}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ImportForm({ name }: { name: ImportKindName }) {
  const kind = importKinds[name];
  const { currency } = useOrganizationPreferences();
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<{ csv: string; packed: string; report: Report; idempotencyKey: string } | null>(null);
  const [imported, setImported] = useState<number | null>(null);
  const utils = trpc.useUtils();
  const check = trpc.imports[name].check.useMutation({ retry: false });
  const run = trpc.imports[name].run.useMutation({ retry: false });
  const csv = file?.csv ?? pasted;
  // What was found in one file says nothing about another, also when the answer comes late.
  const checked = result?.csv === csv ? result : null;
  const problems = checked && checked.report.problemCount > 0;

  const startOver = () => {
    setMessage('');
    setResult(null);
    setImported(null);
  };

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const [chosen] = event.target.files ?? [];
    // The same file can be chosen again after it was corrected.
    event.target.value = '';
    if (!chosen) return;
    startOver();
    try {
      setFile({ name: chosen.name, csv: decodeSpreadsheet(await chosen.arrayBuffer()) });
    } catch (error) {
      setFile(null);
      setMessage(error instanceof Error ? error.message : 'The file could not be read.');
    }
  };

  const checkFile = async () => {
    startOver();
    try {
      const packed = await packFile(csv);
      const { idempotencyKey, ...report } = await check.mutateAsync({ packed });
      setResult({ csv, packed, report, idempotencyKey });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The file could not be checked.');
    }
  };

  const importFile = async () => {
    if (!checked) return;
    setMessage('');
    try {
      const { packed, idempotencyKey } = checked;
      const { imported: count, report } = await run.mutateAsync({ packed, idempotencyKey });
      // Something may have changed since the check, such as a record that someone added meanwhile.
      if (report) return setResult({ ...checked, report });
      setResult(null);
      setFile(null);
      setPasted('');
      setImported(count);
      // The lists and pickers that were open before don't have these records yet.
      void utils.invalidate();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The file could not be imported.');
    }
  };

  return (
    <>
      <p className="mt-4 text-sm leading-6 text-slate-600">{kind.description}</p>
      <Columns kind={kind} />

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-950">1. Fill in a spreadsheet</h2>
          <p className="mb-3 mt-1 text-sm leading-6 text-slate-500">
            Start from the template, or give your own sheet the same column names in its first row. The order does not matter, and
            columns marked * have to be filled in. Write dates like 2026-12-31 and numbers like 1234.56.
          </p>
          <SecondaryButton onClick={() => downloadTemplate(name)}>Download the template</SecondaryButton>
        </div>
        <div>
          <h2 className="text-sm font-semibold text-slate-950">2. Bring it here</h2>
          <p className="mb-3 mt-1 text-sm leading-6 text-slate-500">
            Save it as CSV and choose the file, or copy the cells and paste them. Up to {MAX_IMPORT_ROWS.toLocaleString()} rows at a time.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="erp-button erp-button-secondary cursor-pointer focus-within:ring-2 focus-within:ring-indigo-500">
              Choose a CSV file
              <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" className="sr-only" onChange={choose} disabled={run.isPending} />
            </label>
            {file ? (
              <span className="text-sm text-slate-700">
                {file.name}{' '}
                <button type="button" className="font-semibold text-indigo-700 hover:underline" onClick={() => { setFile(null); startOver(); }}>Remove</button>
              </span>
            ) : null}
          </div>
          {file ? null : (
            <textarea
              aria-label="Cells from your spreadsheet"
              className="erp-input mt-3 font-mono text-xs"
              rows={5}
              wrap="off"
              disabled={run.isPending}
              placeholder="…or paste the cells here, with the column names"
              value={pasted}
              onChange={(event) => { setPasted(event.target.value); startOver(); }}
            />
          )}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-5">
        {checked && !problems ? (
          <PrimaryButton onClick={importFile} disabled={run.isPending}>
            {run.isPending ? 'Importing…' : `Import ${counted(checked.report.rowCount, kind)}`}
          </PrimaryButton>
        ) : (
          <PrimaryButton onClick={checkFile} disabled={check.isPending || !csv.trim()}>{check.isPending ? 'Checking…' : 'Check the file'}</PrimaryButton>
        )}
        <p className="text-sm text-slate-500">
          {checked && !problems ? 'This saves every row, or none if anything goes wrong.' : 'Nothing is saved by checking.'}
        </p>
      </div>

      {message ? <p className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message}</p> : null}
      {imported !== null ? (
        <p className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800" role="status">
          {counted(imported, kind)} {imported === 1 ? 'was' : 'were'} imported. <TextLink href={kind.href}>See them</TextLink>
        </p>
      ) : null}
      {checked?.report.notices.map((notice) => (
        <p key={notice} className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">{notice}</p>
      ))}
      {checked && problems ? <Problems key={checked.idempotencyKey} report={checked.report} /> : null}
      {checked && !problems ? (
        <section aria-label="Result of the check" className="mt-5">
          <p className="text-sm font-semibold text-emerald-800" role="status">
            No problems found in {counted(checked.report.rowCount, kind)}
            {kind.total ? `, ${kind.total} ${formatMoney(checked.report.total, currency)}` : ''}. These are the first rows:
          </p>
          <Preview preview={checked.report.preview} />
        </section>
      ) : null}
    </>
  );
}

/** Imports records from a spreadsheet: choose what, check the file, then save all of it. */
export function ImportPage() {
  const { user } = useAuth();
  const allowed = kindNames.filter((name) => hasPermission(user?.permissions ?? [], importKinds[name].permission));
  // Other pages link here for what they list.
  const requested = useSearchParams().get('kind');
  const [chosen, setChosen] = useState(requested);
  const name = allowed.find((candidate) => candidate === chosen) ?? allowed[0];

  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Import from a spreadsheet"
        description="Add many records at once. The file is checked first, and it is imported as a whole or not at all."
      />
      <section className="erp-card p-5 sm:p-6">
        {name ? (
          <>
            <label className="block max-w-sm">
              <span className="erp-label">What do you want to import?</span>
              <select className="erp-input" value={name} onChange={(event) => setChosen(event.target.value)}>
                {allowed.map((option) => <option key={option} value={option}>{importKinds[option].title}</option>)}
              </select>
            </label>
            <ImportForm key={name} name={name} />
          </>
        ) : <p className="text-sm text-slate-600">Your account cannot create any records that can be imported. Ask an administrator if you need to.</p>}
      </section>
    </>
  );
}
