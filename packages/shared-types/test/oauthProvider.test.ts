import { describe, expect, it } from "bun:test";
import { oauthProviderConfigSchema, oauthProvidersFileSchema } from "../src/oauthProvider.js";

describe("oauthProviderConfigSchema", () => {
  it("parses a dynamic-registration provider with defaults filled in", () => {
    const parsed = oauthProviderConfigSchema.parse({
      id: "readwise",
      authorizationEndpoint: "https://readwise.io/o/authorize/",
      tokenEndpoint: "https://readwise.io/o/token/",
      registrationEndpoint: "https://readwise.io/o/register/",
      clientAuth: "dynamic",
    });
    expect(parsed.scopes).toEqual([]);
    expect(parsed.clientAuth).toBe("dynamic");
  });

  it("rejects clientAuth: dynamic with no registrationEndpoint", () => {
    expect(() =>
      oauthProviderConfigSchema.parse({
        id: "readwise",
        authorizationEndpoint: "https://readwise.io/o/authorize/",
        tokenEndpoint: "https://readwise.io/o/token/",
        clientAuth: "dynamic",
      }),
    ).toThrow();
  });

  it("rejects clientAuth: static with no clientIdEnv", () => {
    expect(() =>
      oauthProviderConfigSchema.parse({
        id: "notion",
        authorizationEndpoint: "https://api.notion.com/v1/oauth/authorize",
        tokenEndpoint: "https://api.notion.com/v1/oauth/token",
        clientAuth: "static",
      }),
    ).toThrow();
  });

  it("parses a providers file with an empty list by default", () => {
    expect(oauthProvidersFileSchema.parse({})).toEqual({ providers: [] });
  });
});
