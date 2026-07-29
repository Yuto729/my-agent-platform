import { z } from "zod";

export const oauthProviderConfigSchema = z
  .object({
    id: z.string(),
    authorizationEndpoint: z.string().url(),
    tokenEndpoint: z.string().url(),
    registrationEndpoint: z.string().url().optional(),
    scopes: z.array(z.string()).default([]),
    /** RFC 8707 resource indicator, when the provider expects one. */
    resource: z.string().url().optional(),
    /** The MCP server URL this provider's tokens authenticate against, if any. */
    mcpUrl: z.string().url().optional(),
    clientAuth: z.enum(["dynamic", "static"]).default("dynamic"),
    clientIdEnv: z.string().optional(),
    clientSecretEnv: z.string().optional(),
  })
  .refine(
    (v) =>
      v.clientAuth === "dynamic"
        ? v.registrationEndpoint !== undefined
        : v.clientIdEnv !== undefined,
    {
      message:
        "clientAuth: dynamic requires registrationEndpoint; clientAuth: static requires clientIdEnv",
    },
  );

export const oauthProvidersFileSchema = z.object({
  providers: z.array(oauthProviderConfigSchema).default([]),
});

export type OAuthProviderConfig = z.infer<typeof oauthProviderConfigSchema>;
export type OAuthProvidersFile = z.infer<typeof oauthProvidersFileSchema>;
