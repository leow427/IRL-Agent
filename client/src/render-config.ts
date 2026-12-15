import { parseServiceUrl } from "../../plugin/src/core/service-url";

/** Fills the shipped configuration's placeholders. Each value is escaped for a JSON string. */
export function renderConfig(template: string, v: { serviceUrl: URL; pluginDir: string; irlVersion: string }): string {
  const values: Record<string, string> = {
    // The plugin checks the address again at startup (PA-86). The origin has no trailing slash, so "/v1" appends cleanly.
    SERVICE_URL: parseServiceUrl(v.serviceUrl.href).origin,
    PLUGIN_DIR: v.pluginDir,
    IRL_VERSION: v.irlVersion,
  };
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`Unknown placeholder ${match} in the configuration template.`);
    return JSON.stringify(value).slice(1, -1);
  });
}
