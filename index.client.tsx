import type { PluginClientContext } from "@amble/plugin/client";
import { OrganizationScreen } from "./client/screen";

export default function contribute(client: PluginClientContext) {
  const cleanup = [
    client.addScreen({
      id: "organization",
      title: "Amble Organization",
      Component: OrganizationScreen,
    }),
    client.addCommandCenterItem({
      id: "open-organization",
      title: "Open Amble Organization",
      icon: "Network",
      keywords: ["company", "ceo", "team", "bots", "goals", "budget"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "organization" });
      },
    }),
  ];
  return async () => {
    for (const remove of cleanup.toReversed()) await remove();
  };
}
