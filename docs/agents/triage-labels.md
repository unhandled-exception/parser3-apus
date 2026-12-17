# Triage Labels

The skills use five canonical triage roles. GitHub labels in this repo use the same strings.

| Label | Meaning |
|---|---|
| `needs-triage` | Maintainer needs to evaluate this issue |
| `needs-info` | Waiting on reporter for more information |
| `ready-for-agent` | Fully specified, ready for an AFK agent |
| `ready-for-human` | Requires human implementation |
| `wontfix` | Will not be actioned |
| `on-hold` | Intentionally postponed; do not start until the label is removed |

When a skill mentions a role (e.g. "apply the `ready-for-agent` label"), use the corresponding label from this table.

`on-hold` is a paused ticket, not a triage role: while it is present, the issue stays open but is excluded from the ready queue and is not assigned to an agent. It does not replace native `blocked-by` dependencies. To resume, remove `on-hold` and add `ready-for-agent` (or `needs-triage` if the issue needs re-evaluation).
