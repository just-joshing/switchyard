// The model, reasoning effort and context tier a session runs with.

/** An image pasted, dropped or attached in the composer, sent inline as base64. */
export interface Image { name: string; mimeType: string; data: string }

export interface Choice { model?: string; effort?: string; context?: string }
export interface ModelInfo { id: string; name: string; efforts: string[]; defaultEffort?: string; longContext: boolean }

/** The wanted effort if the model offers it, else the model's own default, else "high", else its highest. */
export function fitEffort(model: ModelInfo, wanted?: string): string | undefined {
  if (!model.efforts.length) return undefined;
  if (wanted && model.efforts.includes(wanted)) return wanted;
  if (model.defaultEffort) return model.defaultEffort;
  return model.efforts.includes("high") ? "high" : model.efforts[model.efforts.length - 1];
}

export const inference = (c: Choice) => ({
  ...(c.effort ? { reasoningEffort: c.effort } : {}),
  contextTier: (c.context === "long_context" ? "long_context" : "default") as "long_context" | "default",
});
