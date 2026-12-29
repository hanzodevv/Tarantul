import type { ModelChoice, ProviderChoice } from "./actions.js";
import type { SelectOption } from "./types.js";

/**
 * Pure builder for the `/model` switch overlay: a single grouped list with
 * non-selectable provider headers followed by every configured model under
 * that provider. `targets` parallels `options` (null for headers) so the
 * chosen option index maps straight back to a provider/model pair.
 */

export interface ModelPickerTarget {
  provider: string;
  modelId: string;
}

export interface ModelPickerList {
  options: SelectOption[];
  targets: (ModelPickerTarget | null)[];
  /** Index of the currently active model, or the first selectable row. */
  selectedIndex: number;
}

export function buildModelPickerList(
  providers: readonly ProviderChoice[],
  modelsFor: (providerName: string) => readonly ModelChoice[],
): ModelPickerList {
  const options: SelectOption[] = [];
  const targets: (ModelPickerTarget | null)[] = [];
  let selectedIndex = 0;

  for (const provider of providers) {
    const models = modelsFor(provider.name);
    if (models.length === 0) continue;
    options.push({ label: provider.label, header: true });
    targets.push(null);
    for (const model of models) {
      const name = model.displayName?.trim() || model.id;
      if (model.current) selectedIndex = options.length;
      options.push({
        label: name + (model.current ? "  (current)" : ""),
        ...(model.displayName ? { detail: model.id } : {}),
      });
      targets.push({ provider: provider.name, modelId: model.id });
    }
  }

  return { options, targets, selectedIndex };
}
