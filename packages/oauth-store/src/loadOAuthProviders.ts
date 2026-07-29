import { readFileSync } from "node:fs";
import type { OAuthProviderConfig } from "@my-agent-platform/shared-types";
import { oauthProvidersFileSchema } from "@my-agent-platform/shared-types";
import { parse as parseYaml } from "yaml";

export function loadOAuthProviders(yamlPath: string): OAuthProviderConfig[] {
  const raw = readFileSync(yamlPath, "utf-8");
  return oauthProvidersFileSchema.parse(parseYaml(raw)).providers;
}

export function findOAuthProvider(
  providers: OAuthProviderConfig[],
  id: string,
): OAuthProviderConfig | undefined {
  return providers.find((p) => p.id === id);
}
