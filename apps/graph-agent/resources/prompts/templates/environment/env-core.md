[Environment]
local_time: {{localTime}} ({{timeZone}})
host: {{platform}}/{{arch}} ({{hostRuntime}})
mode: {{mode}} | security_policy: {{securityPolicy}}
provider: {{providerId}} | offering: {{offeringId}}
model: {{modelId}} | endpoint: {{endpointLabel}} ({{protocol}})
{{#if contextWindow}}context_window={{contextWindow}}{{/if}}
{{#if maxOutputTokens}}max_output_tokens={{maxOutputTokens}}{{/if}}
{{#if tempDirectoryAlias}}temp_dir: {{tempDirectoryAlias}}{{/if}}
