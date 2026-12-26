const fields = {
  baseMode: "string",
  safetyPolicy: "string",
  loopProfile: "string",
  submodes: "list",
  "conversation.supportsMultiMessage": "boolean",
  "conversation.isGroup": "boolean",
  "conversation.isSingleTurnSlice": "boolean",
  "capabilities.hasAnyTools": "boolean",
  "capabilities.hasServerTools": "boolean",
  "capabilities.hasWebSearch": "boolean",
  "capabilities.hasServerManagedSearch": "boolean",
  "model.providerId": "string",
  "model.offeringId": "string",
  "model.modelId": "string",
  "model.protocol": "string",
  "model.contextWindow": "number",
  "model.maxOutputTokens": "number",
} as const;

type Field = keyof typeof fields;
interface Values {
  string: string;
  number: number | null;
  boolean: boolean;
  list: readonly string[];
}

// Only named host facts are available. No dynamic property traversal or expression evaluation.
export type PromptFacts = { [K in Field]: Values[(typeof fields)[K]] };
export type PromptCondition =
  | { all: PromptCondition[] }
  | { any: PromptCondition[] }
  | { not: PromptCondition }
  | { field: Field; op: "eq" | "neq"; value: string | number | boolean }
  | { field: Field; op: "in" | "notIn"; value: (string | number)[] }
  | { field: Field; op: "contains"; value: string }
  | { field: Field; op: "gte" | "lte"; value: number }
  | { field: Field; op: "exists"; value: boolean };

export function isCondition(input: unknown, depth = 0): input is PromptCondition {
  if (!input || typeof input !== "object" || Array.isArray(input) || depth > 16)
    return false;
  const keys = Object.keys(input);
  if (keys.length === 1) {
    if ("not" in input) return isCondition(input.not, depth + 1);
    const children = "all" in input ? input.all : "any" in input ? input.any : null;
    return (
      Array.isArray(children) &&
      children.length > 0 &&
      children.every(child => isCondition(child, depth + 1))
    );
  }
  if (keys.length !== 3 || !("field" in input && "value" in input && "op" in input))
    return false;
  const { field, value, op } = input;
  if (typeof field !== "string" || !Object.hasOwn(fields, field)) return false;
  const type = fields[field as Field];
  switch (op) {
    case "exists":
      return typeof value === "boolean";
    case "eq":
    case "neq":
      return typeof value === type;
    case "in":
    case "notIn":
      return (
        (type === "string" || type === "number") &&
        Array.isArray(value) &&
        value.length > 0 &&
        value.every(item => typeof item === type)
      );
    case "contains":
      return type === "list" && typeof value === "string";
    case "gte":
    case "lte":
      return type === "number" && typeof value === "number";
    default:
      return false;
  }
}

export function matches(condition: PromptCondition, facts: PromptFacts): boolean {
  if ("all" in condition) return condition.all.every(c => matches(c, facts));
  if ("any" in condition) return condition.any.some(c => matches(c, facts));
  if ("not" in condition) return !matches(condition.not, facts);
  const fact = facts[condition.field];
  switch (condition.op) {
    case "eq":
      return fact === condition.value;
    case "neq":
      return fact !== condition.value;
    case "in":
    case "notIn":
      return condition.value.some(v => v === fact) === (condition.op === "in");
    case "contains":
      return Array.isArray(fact) && fact.includes(condition.value);
    case "gte":
      return typeof fact === "number" && fact >= condition.value;
    case "lte":
      return typeof fact === "number" && fact <= condition.value;
    case "exists":
      return (fact != null) === condition.value;
  }
}
