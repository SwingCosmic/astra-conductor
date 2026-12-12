/** Use the spelling supplied by the active catalog, including imported families. */
export function familyNames(presets: readonly { family: string }[]) {
  return new Map(presets.map(({ family }) => [family.toLowerCase(), family]));
}

function familyWord(word: string, names: ReadonlyMap<string, string>) {
  const key = word.toLowerCase();
  // Some families attach the version directly, e.g. qwen3.7.
  return names.get(key) ?? names.get(key.replace(/\d+(?:\.\d+)*$/, ""));
}

export function modelFamily(id: string, presets: readonly { modelId: string; family: string }[]) {
  const exact = presets.find((item) => item.modelId === id);
  if (exact) return exact.family;
  const names = familyNames(presets);
  for (const word of id.slice(id.lastIndexOf("/") + 1).split("-")) {
    const family = familyWord(word, names);
    if (family) return family;
  }
  return undefined;
}

export function modelDisplayName(id: string, names: ReadonlyMap<string, string>) {
  const slash = id.lastIndexOf("/") + 1;
  let display = "";
  let previousNumeric = false;
  for (const word of id.slice(slash).split("-")) {
    const numeric = /^\d+$/.test(word);
    if (word) {
      if (display) display += previousNumeric && numeric ? "-" : " ";
      const family = familyWord(word, names);
      display += family
        ? family + word.slice(family.length)
        : word.charAt(0).toUpperCase() + word.slice(1);
    }
    previousNumeric = numeric;
  }
  return display ? id.slice(0, slash) + display : id;
}
