/** Use the spelling supplied by the active catalog, including imported families. */
export function familyNames(presets: readonly { family?: string | null }[]) {
  const names = new Map<string, string>();
  for (const { family } of presets) {
    if (family) names.set(family.toLowerCase(), family);
  }
  return names;
}

function stripVersionSuffix(word: string) {
  return word.replace(/\d+(?:\.\d+)*$/, "");
}

function isVersionToken(word: string) {
  return /^v?\d+(?:\.\d+)*$/.test(word);
}

function familyWord(word: string, names: ReadonlyMap<string, string>) {
  const key = word.toLowerCase();
  // Some families attach the version directly, e.g. qwen3.7.
  return names.get(key) ?? names.get(stripVersionSuffix(key));
}

function matchesMultiWordFamily(
  tokens: readonly string[],
  familyTokens: readonly string[],
) {
  const first = familyTokens[0]!;
  for (let start = 0; start < tokens.length; start++) {
    const token = tokens[start]!;
    if (token !== first && stripVersionSuffix(token) !== first) continue;
    let cursor = start + 1;
    let matched = true;
    for (let i = 1; i < familyTokens.length; i++) {
      // Allow version tokens between family words, e.g. gpt-5.4-image-2 -> GPT Image.
      while (cursor < tokens.length && isVersionToken(tokens[cursor]!)) cursor++;
      if (cursor >= tokens.length) {
        matched = false;
        break;
      }
      const next = tokens[cursor]!;
      const target = familyTokens[i]!;
      if (next !== target && stripVersionSuffix(next) !== target) {
        matched = false;
        break;
      }
      cursor++;
    }
    if (matched) return true;
  }
  return false;
}

export function modelFamily(
  id: string,
  presets: readonly { modelId: string; family?: string | null }[],
) {
  const exact = presets.find(item => item.modelId === id);
  if (exact) return exact.family ?? undefined;
  const names = familyNames(presets);
  const tokens = id
    .slice(id.lastIndexOf("/") + 1)
    .toLowerCase()
    .split("-")
    .filter(Boolean);
  const multiWord = [...names.values()]
    .map(name => ({
      name,
      parts: name
        .toLowerCase()
        .split(/[\s-]+/)
        .filter(Boolean),
    }))
    .filter(entry => entry.parts.length > 1)
    .sort((a, b) => b.parts.length - a.parts.length || b.name.length - a.name.length);
  for (const candidate of multiWord) {
    if (matchesMultiWordFamily(tokens, candidate.parts)) return candidate.name;
  }
  for (const word of tokens) {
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
