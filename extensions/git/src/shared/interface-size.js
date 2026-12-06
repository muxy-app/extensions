const SCALES = { regular: 1, large: 1.12, extraLarge: 1.24, huge: 1.4 };

export function interfaceScale(size) {
  return SCALES[size] ?? 1;
}

export function watchInterfaceSize(api = globalThis.muxy, root = document.documentElement) {
  if (!api?.preferences?.get) return () => {};
  const apply = (size) => root.style.setProperty("--ui-scale", String(interfaceScale(size)));
  Promise.resolve(api.preferences.get())
    .then((prefs) => apply(prefs?.interfaceSize))
    .catch(() => {});
  return (
    api.events?.subscribe?.("preferences.changed", (event) => {
      if (event?.key === "interfaceSize") apply(event.value);
    }) ?? (() => {})
  );
}
