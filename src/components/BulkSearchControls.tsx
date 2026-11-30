import React from 'react';
import { ChevronLeft, ChevronRight, Database, Layers, Loader2, PlusCircle, StopCircle, Trash2 } from 'lucide-react';
import type { BulkResultLimit, DiscoveryRunProgress, DiscoveryTelemetry } from '../types/domain';

const LIMIT_OPTIONS: BulkResultLimit[] = [25, 50, 100, 250, 500];

export function BulkLimitSelector({
  resultLimit,
  onChangeLimit,
  expandQueries,
  onChangeExpandQueries,
  pageSize,
  onChangePageSize,
  sortBy,
  onChangeSortBy,
  sortOptions,
}: {
  resultLimit: BulkResultLimit;
  onChangeLimit: (limit: BulkResultLimit) => void;
  expandQueries: boolean;
  onChangeExpandQueries: (expand: boolean) => void;
  pageSize: number;
  onChangePageSize: (size: number) => void;
  sortBy: string;
  onChangeSortBy: (sort: string) => void;
  sortOptions: Array<{ value: string; label: string }>;
}) {
  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B1221] p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span className="font-semibold text-slate-700 dark:text-slate-200">Target Limit:</span>
          <select
            value={resultLimit}
            onChange={(e) => onChangeLimit(Number(e.target.value) as BulkResultLimit)}
            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111A2E] font-mono tabular-nums font-semibold"
          >
            {LIMIT_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt} results
              </option>
            ))}
          </select>
        </div>

        <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={expandQueries || resultLimit > 25}
            disabled={resultLimit > 25}
            onChange={(e) => onChangeExpandQueries(e.target.checked)}
            className="rounded"
          />
          Multi-Query Expansion {resultLimit > 25 ? '(auto)' : ''}
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
          <span>Sort:</span>
          <select
            value={sortBy}
            onChange={(e) => onChangeSortBy(e.target.value)}
            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111A2E]"
          >
            {sortOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
          <span>Per Page:</span>
          <select
            value={pageSize}
            onChange={(e) => onChangePageSize(Number(e.target.value))}
            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111A2E] font-mono tabular-nums"
          >
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
            <option value={250}>250</option>
          </select>
        </label>
      </div>
    </div>
  );
}

export function BulkProgressBanner({
  progress,
  onCancel,
  cancelling,
}: {
  progress: DiscoveryRunProgress | null;
  onCancel: () => void;
  cancelling?: boolean;
}) {
  if (!progress || progress.status !== 'running') return null;
  const pct =
    progress.targetLimit > 0
      ? Math.min(96, Math.max(8, Math.round((progress.uniqueCount / progress.targetLimit) * 100)))
      : 20;

  return (
    <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/80 dark:bg-blue-950/30 p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-blue-900 dark:text-blue-200">
          <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
          <span>{progress.currentStep}</span>
        </div>
        <button
          type="button"
          onClick={onCancel}
          disabled={cancelling}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-[#111A2E] text-rose-700 dark:text-rose-300 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50"
        >
          <StopCircle className="w-3.5 h-3.5" />
          {cancelling ? 'Cancelling...' : 'Cancel Search'}
        </button>
      </div>
      <div className="w-full h-2 rounded-full bg-blue-100 dark:bg-blue-900/40 overflow-hidden">
        <div
          className="h-full bg-blue-600 transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-blue-800 dark:text-blue-300">
        <span>Queries: {progress.completedQueries}/{progress.totalQueries}</span>
        <span>Pages fetched: {progress.pagesFetched}</span>
        <span>Requests: {progress.requestsSent}</span>
        <span>Raw fetched: {progress.currentFetched}</span>
        <span>Unique collected: {progress.uniqueCount} / {progress.targetLimit}</span>
        <span>Est. credits: ~{progress.estimatedCreditsConsumed}</span>
      </div>
    </div>
  );
}

export function BulkTelemetryBar({
  telemetry,
  displayedCount,
  totalStored,
  totalMatching,
}: {
  telemetry: DiscoveryTelemetry | null;
  displayedCount: number;
  totalStored: number;
  totalMatching: number;
}) {
  if (!telemetry && totalStored === 0) return null;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] px-4 py-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
          <Database className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span className="font-mono tabular-nums">
            Showing {displayedCount} on this page · {totalMatching} matching · {totalStored} total stored
          </span>
        </div>
        {telemetry?.providerEstimatedTotal != null && telemetry.providerEstimatedTotal > 0 && (
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Provider Est. Total Available: ~{telemetry.providerEstimatedTotal.toLocaleString()}
          </span>
        )}
      </div>

      {telemetry && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
          <div>
            <span className="text-slate-400 block">Total Fetched</span>
            <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
              {telemetry.totalFetched}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Unique Results</span>
            <span className="font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
              {telemetry.uniqueResults}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Duplicates Removed</span>
            <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
              {telemetry.duplicatesRemoved}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Pages Fetched</span>
            <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
              {telemetry.pagesFetched}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Requests Sent</span>
            <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
              {telemetry.requestsSent}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Failed Requests</span>
            <span className={`font-mono tabular-nums font-bold ${telemetry.failedRequests > 0 ? 'text-rose-600' : 'text-slate-800 dark:text-slate-100'}`}>
              {telemetry.failedRequests}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Est. API Credits</span>
            <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100">
              ~{telemetry.estimatedCreditsConsumed}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Sources Used</span>
            <span className="font-medium text-slate-700 dark:text-slate-300 truncate block" title={telemetry.sourcesUsed.join(', ')}>
              {telemetry.sourcesUsed.length > 0 ? telemetry.sourcesUsed.join(', ') : 'None'}
            </span>
          </div>
        </div>
      )}

      {telemetry?.queriesExecuted && telemetry.queriesExecuted.length > 1 && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate" title={telemetry.queriesExecuted.join(' | ')}>
          Queries ({telemetry.queriesExecuted.length}): {telemetry.queriesExecuted.join(' · ')}
        </p>
      )}
    </div>
  );
}

export function BulkPaginationFooter({
  page,
  totalPages,
  totalStored,
  totalMatching,
  hasMoreStored,
  canFetchMore,
  loadingMoreStored,
  fetchingMoreLive,
  onPrevPage,
  onNextPage,
  onLoadMoreStored,
  onFetchMoreLive,
  onClearStored,
}: {
  page: number;
  totalPages: number;
  totalStored: number;
  totalMatching: number;
  hasMoreStored: boolean;
  canFetchMore: boolean;
  loadingMoreStored?: boolean;
  fetchingMoreLive?: boolean;
  onPrevPage: () => void;
  onNextPage: () => void;
  onLoadMoreStored: () => void;
  onFetchMoreLive: () => void;
  onClearStored?: () => void;
}) {
  if (totalStored === 0 && !canFetchMore) return null;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300 font-mono tabular-nums">
        <span>
          Page {page} of {Math.max(1, totalPages)} · {totalMatching} matching ({totalStored} stored)
        </span>
        {totalPages > 1 && (
          <div className="inline-flex items-center gap-1 ml-2">
            <button
              type="button"
              onClick={onPrevPage}
              disabled={page <= 1 || loadingMoreStored}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              title="Previous page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onNextPage}
              disabled={page >= totalPages || loadingMoreStored}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              title="Next page"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {hasMoreStored && (
          <button
            type="button"
            onClick={onLoadMoreStored}
            disabled={loadingMoreStored}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-100 dark:hover:bg-blue-950/50 cursor-pointer disabled:opacity-50"
          >
            {loadingMoreStored ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlusCircle className="w-3.5 h-3.5" />}
            Load More (Stored Results)
          </button>
        )}

        {canFetchMore && (
          <button
            type="button"
            onClick={onFetchMoreLive}
            disabled={fetchingMoreLive}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {fetchingMoreLive ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlusCircle className="w-3.5 h-3.5" />}
            {fetchingMoreLive ? 'Fetching Next Pages...' : 'Fetch More Results'}
          </button>
        )}

        {onClearStored && totalStored > 0 && (
          <button
            type="button"
            onClick={onClearStored}
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-500 hover:text-rose-600 cursor-pointer"
            title="Clear saved session results for this module"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear Pool
          </button>
        )}
      </div>
    </div>
  );
}
