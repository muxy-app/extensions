// Which Petdex pet to show. A project can override the default; null means the
// default cat, and a missing entry means "same as all projects".
export function choiceFor(projectID, fallback, overrides) {
  if (projectID && overrides && Object.hasOwn(overrides, projectID)) return overrides[projectID];
  return fallback ?? null;
}
