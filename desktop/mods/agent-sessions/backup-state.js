// The badge and active line describe confirmed settings, never draft chips.
export function backupView(state, folder, choice, confirmed) {
  const enabled = state?.state === "enabled";
  const active = enabled ? state.mode === "summary" ? "Searchable text" : "Counts only" : "Off";
  const dirty = folder !== (state?.dir ?? "") || choice !== (state?.mode ?? "counts");
  const needsConsent = dirty && choice === "summary";
  const label = needsConsent ? confirmed ? "Confirm text backup" : "Review text sharing" : "Save changes";
  return { active, dirty, needsConsent, label };
}
