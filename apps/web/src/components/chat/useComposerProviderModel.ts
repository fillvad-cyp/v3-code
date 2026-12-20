import { useEffect } from "react";
import {
  type DraftId,
  deriveEffectiveComposerModelState,
  useComposerDraftModelState,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { draftModelSelectionApplies } from "../../lib/chatThreadActions";
import {
  type ModelSelection,
  type PrincipalLimitControl,
  type ProjectId,
  ProviderDriverKind,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { type UnifiedSettings } from "@t3tools/contracts/settings";
import { getComposerPromptInjectionState, getComposerProviderState } from "./composerProviderState";
import { resolveComposerProviderSelection } from "../ChatView.logic";

function limitedEffort(
  profile: PrincipalLimitControl,
  selection: ModelSelection | null | undefined,
  optionId: string,
) {
  const effort =
    selection?.options?.find((option) => option.id === optionId)?.value ??
    (optionId === "reasoningEffort"
      ? selection?.options?.find((option) => option.id === "effort")?.value
      : undefined);
  const levels = ["none", "minimal", "low", "medium", "high"];
  return typeof effort === "string" &&
    levels.includes(effort) &&
    levels.indexOf(effort) <= levels.indexOf(profile.maxReasoning)
    ? effort
    : profile.maxReasoning;
}

const NO_PROVIDER_MODELS: ServerProvider["models"] = [];

/**
 * The provider instances the composer offers, which one is selected, and the model and options
 * the draft resolves to on it. The draft store is read first so every derivation follows the only
 * hook here; in the composer body they would straddle its later hooks and lose their cache.
 */
export function useComposerProviderModel(
  input: Omit<Parameters<typeof resolveComposerProviderSelection>[0], "entries"> & {
    readonly providerStatuses: ReadonlyArray<ServerProvider>;
    readonly settings: UnifiedSettings;
    readonly limitControl: PrincipalLimitControl | undefined;
    readonly activeProjectId: ProjectId | null;
    readonly threadRef: ScopedThreadRef | DraftId;
    readonly threadModelSelection: ModelSelection | null | undefined;
    readonly projectModelSelection: ModelSelection | null | undefined;
    readonly promptInjectionState: ReturnType<typeof getComposerPromptInjectionState>;
    readonly threadStarted: boolean;
  },
) {
  const {
    providerStatuses,
    settings,
    activeProjectId,
    threadRef,
    threadModelSelection,
    projectModelSelection,
    promptInjectionState,
    candidateInstanceIds,
    lockedProvider,
    lockedInstanceId,
    threadStarted,
  } = input;
  const draftModelState = useComposerDraftModelState(threadRef);
  const profile = input.limitControl;
  const draft = draftModelState.activeProvider
    ? draftModelState.modelSelectionByProvider[draftModelState.activeProvider]
    : undefined;
  const current =
    draftModelSelectionApplies(draftModelState, threadStarted) && draft
      ? draft
      : (threadModelSelection ?? projectModelSelection);
  const allowed = profile && [...profile.subscriptionRoutes, ...profile.uncensoredRoutes];
  const permitted = (selection: ModelSelection | null | undefined) =>
    allowed?.find(
      (route) => route.instanceId === selection?.instanceId && route.model === selection.model,
    );
  const controlled = profile && (permitted(current) ?? profile.defaultRoute);
  const staleDraft = !!profile && !!draft && !permitted(draft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the localStorage draft in sync when the server revokes a route while the composer is open.
  useEffect(() => {
    if (staleDraft && profile) {
      const { instanceId, model } = profile.defaultRoute;
      useComposerDraftStore
        .getState()
        .setModelSelection(threadRef, { instanceId, model }, { replaceOptions: true });
    }
  }, [staleDraft, profile, threadRef]);
  const providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry> = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProjectId,
  );
  const selection = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: controlled
      ? [controlled.instanceId]
      : [
          draftModelSelectionApplies(draftModelState, threadStarted)
            ? draftModelState.activeProvider
            : null,
          ...candidateInstanceIds,
        ],
    lockedProvider: controlled && !permitted(threadModelSelection) ? null : lockedProvider,
    lockedInstanceId,
  });
  const selectedInstanceId =
    selection.selectedProviderEntry?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId;
  const selectedProvider: ProviderDriverKind =
    selection.selectedProviderEntry?.driverKind ?? selection.requestedDriverKind;
  const reasoningOptionId = controlled?.reasoningOptionId ?? "reasoningEffort";
  const modelState =
    controlled && profile
      ? {
          selectedModel: controlled.model,
          modelOptions: {
            [controlled.instanceId]: [
              {
                id: reasoningOptionId,
                value: limitedEffort(
                  profile,
                  permitted(current) ? current : undefined,
                  reasoningOptionId,
                ),
              },
            ],
          },
        }
      : deriveEffectiveComposerModelState({
          draft: draftModelState,
          threadStarted,
          providers: providerStatuses,
          selectedProvider,
          selectedInstanceId,
          requestedInstanceId: selection.requestedInstanceId,
          threadModelSelection,
          projectModelSelection,
          settings,
        });
  const selectedProviderModels = selection.selectedProviderEntry?.models ?? NO_PROVIDER_MODELS;
  const composerProviderState = getComposerProviderState({
    provider: selectedProvider,
    model: modelState.selectedModel,
    models: selectedProviderModels,
    promptInjectionState,
    modelOptions: modelState.modelOptions?.[selectedInstanceId],
  });
  return {
    providerInstanceEntries,
    ...selection,
    selectedInstanceId,
    selectedProvider,
    selectedProviderModels,
    composerModelOptions: modelState.modelOptions,
    selectedModel: modelState.selectedModel,
    composerProviderState,
  };
}
