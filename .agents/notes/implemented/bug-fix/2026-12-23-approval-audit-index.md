# Incremental approval history index

Status: implemented

English | [中文](2026-12-23-approval-audit-index.zh.md)

The first UI poll replayed all audit records synchronously on the Host. The 50-row session limit did not bound the call ID map, and action lookups scanned sessions. The Host now retains bounded histories and live reverse mappings. Model review restores same-session evidence after checking rules; a failed history read cannot trigger the model error allowance.

Install `lib/auto-approve-audit-worker.mjs` beside the Host entry. The worker stores identifiers, action digests, timestamps and byte ranges in Node’s built-in SQLite database, tracking file identities and cursors for incremental reads. JSONL remains authoritative; the index omits action and verdict text. History reads wait for queued appends. Both phases share the start month, and pending records cannot overwrite final results. Retention is user-controlled; Together does not purge source logs.

Run `node scripts/bench-approval-audit.mjs` in the plugin directory. An optional argument points to a separately bundled baseline `auto-approve.ts` module. Node 25.9.0, 675 synthetic sessions, 83,276 reviews, 156,629 lines and 184,865,307 bytes; medians of three separate processes per case. Baseline, initial index build and reopen took 487.8, 963.1 and 14.3 ms for the first query. Maximum intervals on a 2 ms timer during that query were 487.9, 2.6 and 2.5 ms. Main-thread post-GC heap deltas were 102.29, 0.33 and 0.30 MiB; process RSS deltas were 642.7, 19.2 and 10.2 MiB. One hundred distinct action misses took 9.93, 5.64 and 6.22 ms. The index used about 18 MiB. These are not measurements of Desktop startup or user logs.
