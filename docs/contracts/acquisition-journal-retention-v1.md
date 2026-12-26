# Acquisition Journal Retention Contract v1

Status: **Proposed operational policy / manual-only**

Implementation: **Not implemented**
Automatic archive, rename, compaction and deletion: **Disabled**

## 1. Purpose

Acquisition journals are recovery evidence, not disposable debug logs. A retention operation must never make an incomplete transaction undiscoverable or remove the only copy of evidence needed to determine which objects the transaction owns.

This document defines eligibility and a safe manual archive sequence. It does not add a background task, pruning command, automatic retention job or production Host integration.

## 2. Journal states and eligibility

| Journal state | Archive eligibility | Purge eligibility |
|---|---|---|
| Active writer / sharing violation | No | No |
| Pending transaction | No | No |
| Corrupt, torn, malformed, noncanonical or hash-invalid | No; quarantine/review only | No |
| Recovery blocked / ambiguous observation | No | No |
| Committed without RECOVERY_COMPLETE | Not yet | No |
| Recovered without valid RECOVERY_COMPLETE | Not yet | No |
| Committed + valid RECOVERY_COMPLETE(committed-preserved) | Yes, after terminal checks | No automatic purge |
| Recovered + valid RECOVERY_COMPLETE(rolled-back) | Yes, after terminal checks | No automatic purge |

A terminal record is necessary but not sufficient. Every candidate must also have a valid canonical JSONL serialization, continuous sequence numbers, an intact hash chain, the expected journal transaction EA, the expected journal File ID and an exact allowed-root identity.

No operator may resolve a corrupt or ambiguous journal by ignoring it, renaming it out of discovery, or deleting its target objects.

## 3. Proposed default retention values

The proposed defaults are:

- Keep terminal journals in their original online location for at least **30 days** after the verified terminal record timestamp.
- Keep a verified archive copy for at least **180 days** after archive creation.
- Retain the three most recent verified restore points for the relevant project, independently of this journal-specific minimum.
- Do not automatically purge terminal journals or archives when a period expires. Expiry makes an item eligible for review only; it is not deletion authorization.

The values are initial operational defaults, not measured RPO/RTO commitments. An owner-approved change must be versioned. Pending, corrupt, active-writer and blocked journals have no age-based expiry.

## 4. Manual archive preflight

Before an eligible journal is copied:

1. Acquire read-only access and prove that there is no active writer or sharing-violation blocker.
2. Enumerate the journal through the trusted allowed-root handle. Verify canonical filename, root File ID, journal File ID, non-reparse attributes and transaction EA.
3. Parse the entire journal with the strict canonical parser. Recompute and verify every record hash, sequence and terminal state.
4. Verify that every operation has a terminal result and that RECOVERY_COMPLETE covers the exact operation set. A committed journal must contain only preserved-committed results; a rolled-back journal must contain the valid deletion/absence/pre-existing-preservation results for its operations.
5. For a committed transaction, verify the recorded runtime readiness evidence when present. A transaction without RUNTIME_READY evidence remains labelled lease-only and must not be reclassified as runtime-ready.
6. Re-observe the journal handle identity and allowed-root identity immediately before copying. If identity changes, stop.

Any mismatch blocks the archive. A new review is required; do not retry using a path-only fallback.

## 5. Manual archive operation

The proposed archive destination is a separate, access-controlled backup area, for example:

<LOCAL_DATA_ROOT>/backups/acquisition-journal/YYYY-MM/

The archive operation must:

- Preserve the original journal bytes exactly. Do not normalize line endings, reorder JSON fields, recompute hashes or rewrite the record chain.
- Write to a new unique destination name without overwriting an existing archive.
- Produce a manifest containing only non-secret metadata: transaction ID, source root/file identities, original filename, terminal state, record count, byte length, terminal timestamp, archive timestamp and SHA-256 of the exact archived bytes.
- Flush the archive file and manifest, then close and reopen them.
- Recompute the archived file hash and length; parse it again with the canonical journal parser; re-check the terminal state and transaction ID.
- Verify that the archive copy is on the intended protected backup target. A second verified copy on independent storage is recommended before any later purge review.

The manifest is evidence of byte equality, not a signature. The SHA-256 chain does not authenticate the writer. Protect the archive directory with restrictive OS ACLs and do not place secrets or token contents in the manifest.

## 6. Source journal removal

Archive creation does **not** authorize source removal.

A later source-removal proposal must prove all of the following again:

- The source journal is still the exact same File ID + transaction EA object that was archived.
- The archive file and manifest pass a fresh reopen, hash, byte-length and canonical-parse verification.
- At least one independently protected verified restore copy exists; the project's minimum three recent verified restore points remain intact.
- No active or pending recovery operation references the journal.
- The removal is an explicit, reviewed, owner-authorized operation with a recorded reason and evidence.

Removal, when authorized, must be performed by a handle-bound operation against the exact object, not by a name/path-only delete. A failed or ambiguous verification means preserve the source.

## 7. Purge and legal/incident hold

There is no automatic archive purge or source-journal pruning in v1.

Purge requires a separate owner approval after checking retention expiry, incident/security/legal holds, backup independence, restore-point count, archive integrity and whether any recovery investigation references the evidence. A hold always overrides the elapsed retention period.

## 8. Failure handling

- Interrupted copy: preserve both source and partial archive as evidence; mark the archive incomplete and never treat it as eligible.
- Manifest mismatch or archive parse failure: quarantine the archive candidate, preserve the source, and record the failure.
- Active writer or identity change: abort before copy or source removal.
- Unavailable backup target: do not fall back to the same source directory or silently downgrade to a same-volume copy.
- Uncertain source deletion result: reopen and re-observe by handle; never blindly repeat a path-based delete.

## 9. Implementation boundary

The current runtime-config package retains terminal journals in place and has no automatic archive, rename, compaction or purge operation. This contract is reviewable design only. A future implementation must add dry-run output, exact identities, fault injection at every copy/flush/reopen/manifest/source-removal boundary and restore drills before it can be considered implemented or enabled.
