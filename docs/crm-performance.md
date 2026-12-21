# CRM performance changes

Read-only Development measurements and implementation review, 21 December 2026.

## Root cause

Module paging was applied after fetching an owner's complete record set. Related
enquiries were then read in sequential batches for every lead, although only one
page was displayed. Dashboard reads restored/reconciled the CRM checkpoint before
calculating totals. These costs were incurred before producing a useful response.

## Changes

- Module and follow-up tables use 10 records per page, with totals and stable ordering.
- Supported module predicates, ordering, offsets and counts run in Catalyst. Only
  the returned page's related enquiries and companies are hydrated.
- Complex predicates retain canonical SQL validation, with narrowed search
  candidates and bounded parallel reads. Filters are never silently dropped.
- Home loads current inbox candidates, the requested follow-up dates, and bounded
  active-record lists rather than all owned leads.
- Dashboard totals, details, conversion and timing have independent read paths.
  Conversion analysis loads on request without blocking the dashboard.
- Dashboard and Home no longer require restoring the full CRM checkpoint for
  their normal read paths. Financial mutations retain authoritative confirmation.
- Backend reads use bounded concurrency, small warm-instance caches, single-flight
  deduplication and local write invalidation. A three-second cache TTL limits reuse
  across separate instances; in-flight reads can add their own latency.
- User configuration is cached by configuration revision; sessions are read fresh.
- Browser caches stay in memory, have age/size limits, and revalidate stale pages.
  Normal browsing retains approximately 300 records, plus the active detail context
  and pending writes. Nothing is persisted to local storage.
- Major screens are separate lazy-loaded JavaScript chunks.
- Eligible stage and nonfinancial edits show pending changes immediately and roll
  back on failure. Acceptance, conversion, ownership and financial changes await
  server confirmation.
- Requests without a CRM session cookie are rejected before loading the database.
- Server timing, datastore request counts and slow-request logs support monitoring.

## Measurements

The reference owner had 3,671 leads; 1,240 matched Active Leads at test time.
These are local diagnostics against the live Development datastore, not browser
end-to-end percentiles or latency guarantees.

| Operation | Before | After |
| --- | ---: | ---: |
| Lead loader | 23.77 s | 0.57 s for the first 10 active leads |
| Lead-loader internal payload | 3.25 MB | 9.1 KB |
| Dashboard totals | Full checkpoint-dependent request | 1.78–2.57 s in measured diagnostic runs |
| Immediate repeated dashboard totals | Recalculated | Under 1 ms from the warm diagnostic cache |

Adjacent lead-page reads measured 0.36–0.50 s. Results vary with network conditions,
permissions, matching records, cold starts and report date ranges.

## Verification

Regression coverage includes first/middle/final/empty pages, count and ordering
correctness, role scoping, cache expiry and invalidation during an in-flight read,
concurrency bounds, optimistic rollback, financial exclusions, native dashboard
data, Home, follow-ups, and the payment-plan workflow.

Performance-related tests also pass with a 96 MB Node heap limit. This is a
constrained-memory backend test; it is not a physical low-end-device/browser test.
No browser was accessed during this work. Physical-device rendering and throttled
browser/network QA remain unverified.

The same-origin API routing is retained. Catalyst-managed infrastructure is
unchanged; the implementation reduces and bounds database work rather than
claiming that a new load balancer removes query cost. Large report ranges and
complex searches can still take longer than normal paged module reads.
