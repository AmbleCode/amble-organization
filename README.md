# Amble Organization

Gives your Bots a company structure: one CEO, coordinators under it and workers under them. Each role is
an existing Bot. Goals and advisory budgets are kept per role.

See [ADR-0321](../../../docs/adr/0321-amble-organization-plugin.md) and the
[design](../../../docs/design/amble-organization.md).

Status: preview. It is listed in Plugins and installs from the `amble-organization-v0.1.0-preview.1` add-on
release, which is separate from the main Amble release. Review the source first: plugins run trusted code.

## What it does

- **Org chart screen.** Open Amble Organization from the Command Center. Create an Organization by giving an
  existing Bot the CEO role, then add coordinators and workers by Bot id, set goals and set a monthly token
  budget per role.
- **Tools for the CEO and coordinators.** When one of those Bots opens a chat, the plugin adds
  `org_get_chart`, `org_update_goal`, `org_add_goal` and `org_register_role`, plus role instructions.
  Workers get `org_get_chart` and `org_update_goal`. Every call is limited to the role's own reporting line.
- **Autonomy.** _Approve key actions_ tells the Bots to ask you before spending, posting, hiring or using a
  connected account. _Autonomous within budget_ tells them to work until an advisory budget is over.

## What it does not do

- **Roles grant nothing.** A Bot keeps its own computer, tools, projects and permissions. Delegation still
  goes through `handoff_to_bot` and its host-enforced limits.
- **Budgets are advisory.** The host has no per-Bot ledger. Usage comes from the provider's reported usage
  after each turn, so a missing cost is shown as unpriced, never as zero, and a limit warns without stopping
  a Bot. Provider usage readings are treated as cumulative and are unverified for providers other than Claude
  and OpenCode.
- **It does not edit Bots or Bots Projects.** A plugin cannot write them. Agents mirror a team into a Project
  with `manage_bots_project`, so the chart and a Project can drift apart.
- **Tools reach only providers that accept plugin tools.** On a provider with native Amble tools they need
  Amble tools enabled for that provider. Tools attach when a chat opens as interactive, which includes
  scheduled wakes of an existing Bot. An archived Bot gets none.
- **No live status yet.** The chart does not show whether a Bot's computer is online.
- **Bots are identified by id** typed in the screen. The Bot label on a chat is a discovery hint, not proof of
  identity, which is why roles never carry authority.

## Storage

One file, `organizations.json`, in the plugin's host data directory. Writes are atomic and serialized. A file
that cannot be read is reported and left untouched.

## Develop

```bash
npx vitest run --root extensions/amble-organization
```
