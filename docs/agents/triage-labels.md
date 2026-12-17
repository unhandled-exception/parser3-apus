# Triage Labels

The skills use five canonical triage roles. GitHub labels in this repo use the same strings.

| Label | Meaning |
|---|---|
| `needs-triage` | Maintainer needs to evaluate this issue |
| `needs-info` | Waiting on reporter for more information |
| `ready-for-agent` | Fully specified, ready for an AFK agent |
| `ready-for-human` | Requires human implementation |
| `wontfix` | Will not be actioned |

When a skill mentions a role (e.g. "apply the `ready-for-agent` label"), use the corresponding label from this table.

## Paused tickets

`on-hold` is not a triage role. It marks a ticket as paused (intentionally postponed): while the label is present, do not start the issue and do not assign it to an agent. It does not replace native `blocked-by` dependencies. To resume, remove `on-hold` and add `ready-for-agent` (or `needs-triage` if the issue needs re-evaluation).
