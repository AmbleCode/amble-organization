// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OrganizationScreen } from "../client/screen";

const failures = new Map<string, Error>();
const snapshot = {
  organizations: [
    {
      organization: {
        id: "org-1",
        name: "Acme",
        autonomy: "approve-key-actions",
        roles: [
          {
            id: "role-1",
            parentId: null,
            kind: "ceo",
            botId: "bot-1",
            projectId: null,
            title: "CEO",
          },
        ],
        goals: [],
        budgets: [],
        usage: [],
        createdAt: "2026-12-22T00:00:00.000Z",
      },
      budgets: [],
    },
  ],
};
const calls = new Map<string, (input: unknown) => Promise<unknown>>();

vi.mock("react-native", () => import("react-native-web"));
vi.mock("@amble/plugin/client", () => ({
  useRpc: (rpc: { name: string }) => {
    let call = calls.get(rpc.name);
    if (!call) {
      call = async () => {
        const failure = failures.get(rpc.name);
        if (failure) throw failure;
        return rpc.name === "org_snapshot" ? snapshot : {};
      };
      calls.set(rpc.name, call);
    }
    return call;
  },
}));

afterEach(() => {
  cleanup();
  failures.clear();
});

const theme = { colors: new Proxy({}, { get: () => "#000000" }) };
const show = () => render(<OrganizationScreen theme={theme as never} {...({} as object)} />);
const card = (button: HTMLElement) => button.parentElement!.parentElement!;

async function saveBudget() {
  show();
  const input = await screen.findByLabelText("Token limit per month");
  fireEvent.change(input, { target: { value: "50000" } });
  // Buttons remount on every render, so they are looked up after typing and again after the failure.
  fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
  await screen.findByRole("alert");
  return screen.getByRole("button", { name: "Save budget" });
}

it("shows a failed save beside its button, without the validator dump", async () => {
  failures.set(
    "set_budget",
    new Error(
      '[\n  { "code": "unrecognized_keys", "keys": ["orgId"] }\n] requestType=plugin.rpc.invoke.request code=handler_error',
    ),
  );
  const button = await saveBudget();
  const alert = within(card(button)).getByRole("alert");
  expect(alert.textContent).toBe("That did not work, and nothing was changed. Try again.");
  expect(screen.getByLabelText<HTMLInputElement>("Token limit per month").value).toBe("50000");
});

it("shows a refusal as its sentence, without the request details", async () => {
  failures.set(
    "set_budget",
    new Error(
      "ROLE_NOT_FOUND: That role no longer exists. requestType=plugin.rpc.invoke.request code=handler_error",
    ),
  );
  const button = await saveBudget();
  expect(within(card(button)).getByRole("alert").textContent).toBe("That role no longer exists.");
});
