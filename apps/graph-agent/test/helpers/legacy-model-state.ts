export function legacyModelState(
  version: 4 | 5 | 6,
  table: "model_state" | "model_state_v4" = "model_state",
) {
  return `CREATE TABLE ${table} (
id INTEGER PRIMARY KEY CHECK(id=1),
settings_revision TEXT NOT NULL,
active_pack TEXT NOT NULL,
previous_pack TEXT,
selected_config_id INTEGER REFERENCES model_configs(id) ON DELETE SET NULL,
${version >= 5 ? "protocol TEXT," : ""}
operation_id TEXT,
profile_id TEXT,
binding_revision TEXT
);`;
}
