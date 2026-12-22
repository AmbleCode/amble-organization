import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc, type PluginScreenProps } from "@amble/plugin/client";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import * as a from "../shared/actions";
import type { Autonomy, Role } from "../shared/model";
import { budgetText, chartRows, nextStatus, sortGoals } from "./chart";

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; snapshot: a.Snapshot };

const AUTONOMY_LABEL: Record<Autonomy, string> = {
  "approve-key-actions": "Approve key actions",
  "within-budget": "Autonomous within budget",
};
const BUDGET_PREFIX = { ok: "Budget: ", warn: "Near budget: ", over: "Over budget: " } as const;
const message = (error: unknown) => {
  const text = error instanceof Error ? error.message : "";
  // Refusals are "CODE: sentence", followed by the host's request details. Only the sentence is for
  // the person; anything else, such as a validator dump, is replaced.
  const found = /\b(?:ORG|ROLE|GOAL)_[A-Z_]+: (.+?)(?: requestType=|$)/.exec(text);
  return found ? found[1]! : "That did not work, and nothing was changed. Try again.";
};

export function OrganizationScreen({ theme }: PluginScreenProps) {
  const c = theme.colors;
  const s = useMemo(
    () =>
      StyleSheet.create({
        root: { flex: 1, backgroundColor: c.surface0 },
        content: { padding: 24, gap: 24, maxWidth: 880, width: "100%", alignSelf: "center" },
        heading: { color: c.foreground, fontSize: 24, lineHeight: 32, fontWeight: "600" },
        section: { color: c.foregroundMuted, fontSize: 12, lineHeight: 20, fontWeight: "600" },
        text: { color: c.foreground, fontSize: 14, lineHeight: 20 },
        muted: { color: c.foregroundMuted, fontSize: 12, lineHeight: 20 },
        error: { color: c.statusDanger, fontSize: 14, lineHeight: 20 },
        row: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
        card: {
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 8,
          backgroundColor: c.surface1,
          padding: 12,
          gap: 8,
        },
        input: {
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 8,
          backgroundColor: c.surface1,
          color: c.foreground,
          padding: 12,
          minHeight: 44,
          fontSize: 14,
          flexGrow: 1,
          minWidth: 160,
        },
        button: {
          minHeight: 44,
          paddingHorizontal: 12,
          borderRadius: 8,
          justifyContent: "center",
          borderWidth: 1,
          borderColor: c.border,
        },
        primary: { backgroundColor: c.accent, borderColor: c.accent },
        selected: { backgroundColor: c.surface2 },
        buttonText: { color: c.foreground, fontSize: 14, lineHeight: 20 },
        primaryText: { color: c.accentForeground, fontSize: 14, lineHeight: 20 },
      }),
    [c],
  );

  const getSnapshot = useRpc(a.getSnapshot);
  const rpc = {
    create: useRpc(a.createOrganization),
    remove: useRpc(a.deleteOrganization),
    autonomy: useRpc(a.setAutonomy),
    addRole: useRpc(a.addRole),
    removeRole: useRpc(a.removeRole),
    budget: useRpc(a.setBudget),
    addGoal: useRpc(a.addGoal),
    updateGoal: useRpc(a.updateGoal),
  };

  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [orgId, setOrgId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ at: string; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const refresh = useCallback(async () => {
    try {
      const snapshot = await getSnapshot({});
      if (alive.current) setLoad({ state: "ready", snapshot });
    } catch (error) {
      if (alive.current) setLoad({ state: "error", message: message(error) });
    }
  }, [getSnapshot]);
  useEffect(() => void refresh(), [refresh]);

  /** One change at a time: a second tap while one is pending is ignored, and the form keeps its text. */
  const run = async (at: string, change: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      await change();
      await refresh();
      return true;
    } catch (error) {
      if (alive.current) setNotice({ at, text: message(error) });
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  // Shown beside the control that failed: the screen scrolls, so one banner at the top goes unseen.
  const problem = (at: string) =>
    notice?.at === at ? (
      <Text accessibilityRole="alert" style={s.error}>
        {notice.text}
      </Text>
    ) : null;

  const Button = ({
    label,
    onPress,
    primary,
    selected,
    disabled,
  }: {
    label: string;
    onPress(): void;
    primary?: boolean;
    selected?: boolean;
    disabled?: boolean;
  }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled || busy, selected: !!selected }}
      disabled={disabled || busy}
      onPress={onPress}
      style={[
        s.button,
        primary && s.primary,
        selected && s.selected,
        (disabled || busy) && { opacity: 0.5 },
      ]}
    >
      <Text style={primary ? s.primaryText : s.buttonText}>{label}</Text>
    </Pressable>
  );

  const [name, setName] = useState("");
  const [ceoBot, setCeoBot] = useState("");
  const [newAutonomy, setNewAutonomy] = useState<Autonomy>("approve-key-actions");
  const [parentId, setParentId] = useState<string | null>(null);
  const [roleKind, setRoleKind] = useState<"coordinator" | "worker">("coordinator");
  const [roleBot, setRoleBot] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [goalOwner, setGoalOwner] = useState<string | null>(null);
  const [goalText, setGoalText] = useState("");
  const [budgetRole, setBudgetRole] = useState<string | null>(null);
  const [budgetTokens, setBudgetTokens] = useState("");

  if (load.state === "loading")
    return (
      <View style={s.root}>
        <Text style={[s.text, { padding: 24 }]}>Loading Organizations…</Text>
      </View>
    );
  if (load.state === "error")
    return (
      <View style={[s.root, { padding: 24, gap: 12 }]}>
        <Text style={s.error}>{load.message}</Text>
        <Text style={s.muted}>
          Your Organizations are kept on this computer. Nothing was changed.
        </Text>
        <View style={s.row}>
          <Button label="Try again" onPress={() => void refresh()} primary />
        </View>
      </View>
    );

  const { organizations } = load.snapshot;
  const current = organizations.find((o) => o.organization.id === orgId) ?? organizations[0];
  const org = current?.organization;
  const rows = org ? chartRows(org, current.budgets) : [];
  const roleById = (id: string): Role | undefined => org?.roles.find((r) => r.id === id);
  const parent = parentId ?? org?.roles.find((r) => r.kind === "ceo")?.id ?? null;
  const owner = goalOwner ?? parent;
  const budgetTarget = budgetRole ?? parent;

  return (
    <ScrollView style={s.root} contentContainerStyle={s.content}>
      <Text accessibilityRole="header" style={s.heading}>
        Amble Organization
      </Text>
      <Text style={s.muted}>
        Roles and goals are saved on this computer. They organize your Bots and grant nothing: each
        Bot keeps its own computer, tools and permissions.
      </Text>
      {!org ? (
        <View style={s.card}>
          <Text style={s.text}>Create an Organization to give a Bot the CEO role.</Text>
          <TextInput
            accessibilityLabel="Organization name"
            placeholder="Organization name"
            placeholderTextColor={c.foregroundMuted}
            style={s.input}
            value={name}
            onChangeText={setName}
            maxLength={80}
          />
          <TextInput
            accessibilityLabel="CEO Bot id"
            placeholder="Bot id for the CEO"
            placeholderTextColor={c.foregroundMuted}
            style={s.input}
            value={ceoBot}
            onChangeText={setCeoBot}
            autoCapitalize="none"
            maxLength={80}
          />
          <View style={s.row}>
            {(Object.keys(AUTONOMY_LABEL) as Autonomy[]).map((k) => (
              <Button
                key={k}
                label={AUTONOMY_LABEL[k]}
                selected={newAutonomy === k}
                onPress={() => setNewAutonomy(k)}
              />
            ))}
          </View>
          <View style={s.row}>
            <Button
              label="Create Organization"
              primary
              disabled={!name.trim() || !ceoBot.trim()}
              onPress={() =>
                void run("create", async () => {
                  const created = await rpc.create({
                    name: name.trim(),
                    autonomy: newAutonomy,
                    ceoBotId: ceoBot.trim(),
                  });
                  setOrgId(created.orgId);
                  setName("");
                  setCeoBot("");
                })
              }
            />
          </View>
          {problem("create")}
        </View>
      ) : (
        <>
          {organizations.length > 1 ? (
            <View style={s.row}>
              {organizations.map((o) => (
                <Button
                  key={o.organization.id}
                  label={o.organization.name}
                  selected={o.organization.id === org.id}
                  onPress={() => setOrgId(o.organization.id)}
                />
              ))}
            </View>
          ) : null}
          <Text accessibilityRole="header" style={s.heading}>
            {org.name}
          </Text>

          <View style={s.card}>
            <Text style={s.section}>AUTONOMY</Text>
            <View style={s.row}>
              {(Object.keys(AUTONOMY_LABEL) as Autonomy[]).map((k) => (
                <Button
                  key={k}
                  label={AUTONOMY_LABEL[k]}
                  selected={org.autonomy === k}
                  onPress={() =>
                    void run("autonomy", () => rpc.autonomy({ orgId: org.id, autonomy: k }))
                  }
                />
              ))}
            </View>
            <Text style={s.muted}>
              {org.autonomy === "approve-key-actions"
                ? "Bots are told to ask you before spending money, posting externally, hiring or using a connected account."
                : "Bots are told to work on their own until an advisory budget is over. Budgets warn; they cannot stop a Bot."}
            </Text>
            {problem("autonomy")}
          </View>

          <View style={{ gap: 8 }}>
            <Text style={s.section}>REPORTING LINES</Text>
            {rows.map(({ role, depth, openGoals, budget }) => (
              <View key={role.id} style={[s.card, { marginLeft: depth * 20 }]}>
                <Text
                  style={s.text}
                  accessibilityLabel={`${role.title}, ${role.kind}, Bot ${role.botId}`}
                >
                  {role.title} · {role.kind}
                </Text>
                <Text style={s.muted}>
                  Bot {role.botId} · {openGoals} open {openGoals === 1 ? "goal" : "goals"}
                </Text>
                {budget ? (
                  <Text style={budget.level === "ok" ? s.muted : s.error}>
                    {BUDGET_PREFIX[budget.level]}
                    {budgetText(budget)}
                  </Text>
                ) : null}
                <View style={s.row}>
                  {role.kind !== "worker" ? (
                    <Button
                      label={`Add report to ${role.title}`}
                      selected={parent === role.id}
                      onPress={() => setParentId(role.id)}
                    />
                  ) : null}
                  <Button
                    label={`Set goal for ${role.title}`}
                    selected={owner === role.id}
                    onPress={() => setGoalOwner(role.id)}
                  />
                  <Button
                    label={`Budget for ${role.title}`}
                    selected={budgetTarget === role.id}
                    onPress={() => setBudgetRole(role.id)}
                  />
                  {role.kind !== "ceo" ? (
                    <Button
                      label={`Remove ${role.title}`}
                      onPress={() =>
                        void run(role.id, () => rpc.removeRole({ orgId: org.id, roleId: role.id }))
                      }
                    />
                  ) : null}
                </View>
                {problem(role.id)}
              </View>
            ))}
          </View>

          <View style={s.card}>
            <Text style={s.section}>
              ADD A BOT UNDER {(roleById(parent ?? "")?.title ?? "").toUpperCase()}
            </Text>
            <View style={s.row}>
              {(["coordinator", "worker"] as const).map((k) => (
                <Button
                  key={k}
                  label={k === "coordinator" ? "Coordinator" : "Worker"}
                  selected={roleKind === k}
                  onPress={() => setRoleKind(k)}
                />
              ))}
            </View>
            <TextInput
              accessibilityLabel="Role title"
              placeholder="Role title"
              placeholderTextColor={c.foregroundMuted}
              style={s.input}
              value={roleTitle}
              onChangeText={setRoleTitle}
              maxLength={80}
            />
            <TextInput
              accessibilityLabel="Bot id"
              placeholder="Bot id"
              placeholderTextColor={c.foregroundMuted}
              style={s.input}
              value={roleBot}
              onChangeText={setRoleBot}
              autoCapitalize="none"
              maxLength={80}
            />
            <View style={s.row}>
              <Button
                label="Add to Organization"
                primary
                disabled={!parent || !roleTitle.trim() || !roleBot.trim()}
                onPress={() =>
                  void run("add-role", async () => {
                    await rpc.addRole({
                      orgId: org.id,
                      parentId: parent!,
                      kind: roleKind,
                      botId: roleBot.trim(),
                      title: roleTitle.trim(),
                    });
                    setRoleTitle("");
                    setRoleBot("");
                  })
                }
              />
            </View>
            {problem("add-role")}
          </View>

          <View style={s.card}>
            <Text style={s.section}>
              ADVISORY BUDGET FOR {(roleById(budgetTarget ?? "")?.title ?? "").toUpperCase()}
            </Text>
            <TextInput
              accessibilityLabel="Token limit per month"
              placeholder="Token limit per month (empty clears it)"
              placeholderTextColor={c.foregroundMuted}
              style={s.input}
              value={budgetTokens}
              onChangeText={(t) => setBudgetTokens(t.replace(/[^0-9]/g, ""))}
              keyboardType="number-pad"
              maxLength={12}
            />
            <Text style={s.muted}>
              Built from the usage each provider reports. A turn with no reported cost is counted as
              unpriced, never as free.
            </Text>
            <View style={s.row}>
              <Button
                label="Save budget"
                primary
                disabled={!budgetTarget}
                onPress={() =>
                  void run("budget", () =>
                    rpc.budget({
                      orgId: org.id,
                      roleId: budgetTarget!,
                      period: "month",
                      tokens: budgetTokens ? Number(budgetTokens) : null,
                      costUsd: null,
                    }),
                  )
                }
              />
            </View>
            {problem("budget")}
          </View>

          <View style={{ gap: 8 }}>
            <Text style={s.section}>GOALS</Text>
            {org.goals.length === 0 ? (
              <Text style={s.muted}>
                No goals yet. Set one for the CEO below, then ask the CEO to start.
              </Text>
            ) : null}
            {sortGoals(org.goals).map((g) => (
              <View key={g.id} style={s.card}>
                <Text style={s.text}>{g.text}</Text>
                <Text style={s.muted}>
                  {roleById(g.ownerRoleId)?.title ?? "Removed role"} · {g.status}
                </Text>
                {g.lastReport ? <Text style={s.muted}>Report: {g.lastReport}</Text> : null}
                <View style={s.row}>
                  <Button
                    label={`Mark ${g.text.slice(0, 40)} as ${nextStatus(g.status)}`}
                    onPress={() =>
                      void run(g.id, () =>
                        rpc.updateGoal({
                          orgId: org.id,
                          goalId: g.id,
                          status: nextStatus(g.status),
                        }),
                      )
                    }
                  />
                  {g.status !== "cancelled" && g.status !== "done" ? (
                    <Button
                      label={`Cancel ${g.text.slice(0, 40)}`}
                      onPress={() =>
                        void run(g.id, () =>
                          rpc.updateGoal({ orgId: org.id, goalId: g.id, status: "cancelled" }),
                        )
                      }
                    />
                  ) : null}
                </View>
                {problem(g.id)}
              </View>
            ))}
            <View style={s.card}>
              <Text style={s.section}>
                NEW GOAL FOR {(roleById(owner ?? "")?.title ?? "").toUpperCase()}
              </Text>
              <TextInput
                accessibilityLabel="Goal"
                placeholder="What should this role achieve?"
                placeholderTextColor={c.foregroundMuted}
                style={[s.input, { minHeight: 88 }]}
                value={goalText}
                onChangeText={setGoalText}
                multiline
                maxLength={2000}
              />
              <View style={s.row}>
                <Button
                  label="Add goal"
                  primary
                  disabled={!owner || !goalText.trim()}
                  onPress={() =>
                    void run("new-goal", async () => {
                      await rpc.addGoal({
                        orgId: org.id,
                        ownerRoleId: owner!,
                        text: goalText.trim(),
                      });
                      setGoalText("");
                    })
                  }
                />
              </View>
              {problem("new-goal")}
            </View>
          </View>

          <View style={s.card}>
            <Text style={s.section}>DELETE THIS ORGANIZATION</Text>
            <Text style={s.muted}>
              Deletes roles, goals and usage records. Your Bots, Projects and chats are not changed.
            </Text>
            <View style={s.row}>
              {confirmDelete ? (
                <>
                  <Button
                    label="Delete Organization"
                    primary
                    onPress={() =>
                      void run("delete", async () => {
                        await rpc.remove({ orgId: org.id });
                        setConfirmDelete(false);
                        setOrgId(null);
                      })
                    }
                  />
                  <Button label="Keep it" onPress={() => setConfirmDelete(false)} />
                </>
              ) : (
                <Button label="Delete…" onPress={() => setConfirmDelete(true)} />
              )}
            </View>
            {problem("delete")}
          </View>
        </>
      )}
    </ScrollView>
  );
}
