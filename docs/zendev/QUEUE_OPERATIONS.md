# Queue interventions

## Competing status labels on an open Issue

GitHub deletes a label by name. A later application of the same name can
replace the one a workflow inspected. [#791](https://github.com/drevendev/trade_simulation/issues/791)
therefore uses the controlled reconciliation option of
[SLP-802-02](https://github.com/drevendev/trade_simulation/pull/802#issuecomment-6392186280).
The automatic event handler reports conflicts on open Issues. Both manual
batch modes list them. Only closed Issues are cleaned automatically.

For a conflict, the operator coordinates a window with all label writers,
including manual editors and integrations. Keep writers paused until
verification is complete. If exclusivity cannot be established, leave the
labels in place and record the conflict.

1. Run `python scripts/issue_status.py reconcile-open --repo OWNER/REPO --issue N --dry-run`.
2. Check the timeline and the source of the last edit independently. Verify
   the ID of the most recent status application that is still in effect.
   Wait for complete history if reads conflict or the last edit is missing.
3. With the writers still paused, run
   `python scripts/issue_status.py reconcile-open --repo OWNER/REPO --issue N --apply --writers-paused --expect-event EVENT_ID`.
4. Verify the one surviving status and unchanged non-status labels on the Issue.
   If a read fails after a removal, inspect the current state and restart
   with the dry run. Never blindly replay a write.

The exclusive window is a human guarantee. GitHub provides no lock through
this command. Open-Issue apply is unavailable inside Actions.

## Repeated refusals on a PR

The [rework workflow](../../.github/workflows/rework-bound.yml) reads the active
scheme on master. On an eligible new refusal by the verdict owner, it checks
the whole conversation. At the configured limit it adds `status:needs-decision`
and one comment linking the refusals. The researcher records a decision
against the current head to continue, narrow the scope or close the work.
The marker gives no approval and never closes a PR.

If reads disagree, inspect the current PR and retry the original run after
the conversation has settled. A recorded handoff suppresses duplicate
comments. Keep the existing review and integration checks in place.
