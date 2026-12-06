import { ask } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import { t } from "./i18n";

/**
 * Before openft takes the radio on `port` ("" = any port, while looking for
 * it): when another program has it (a rigctld left behind, MSHV, om-ingestion…),
 * asks once and closes them. The person has nothing else to do.
 * false: the person said not now.
 */
export async function clearRadioWay(port: string): Promise<boolean> {
  const list = await api.inTheWay(port).catch(() => []);
  if (!list.length) return true;
  const names = [...new Set(list.map((o) => o.name))].join(", ");
  const ok = await ask(t("way.text", { list: names }), { title: t("way.title"), kind: "warning", okLabel: t("way.ok"), cancelLabel: t("way.no") });
  api.logUi(`in the way of the radio: ${names}; ${ok ? "closing" : "not now"}`).catch(() => {});
  if (ok) await api.clearWay(port).catch(() => {});
  return ok;
}
