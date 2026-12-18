import type { ModelSelection, ProviderDriverKind } from "@t3tools/contracts";

export function delegatedCompletionWindowMs(
  driver: ProviderDriverKind,
  source: ModelSelection,
  current: ModelSelection,
): number {
  if (
    driver !== "opencode" ||
    source.instanceId !== current.instanceId ||
    source.model !== current.model
  ) {
    return 0;
  }
  return source.model === "refuseless-main/kimi-k3.1-pro-abliterated" ||
    source.model === "refuseless/kimi-k3.1-pro-abliterated"
    ? 30_000
    : 0;
}
