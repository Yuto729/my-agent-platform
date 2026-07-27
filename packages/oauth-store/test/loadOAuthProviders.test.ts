import { describe, expect, it } from "bun:test";
import { findOAuthProvider, loadOAuthProviders } from "../src/loadOAuthProviders.js";

describe("loadOAuthProviders", () => {
  it("loads oauth-providers.yaml and includes the readwise provider", () => {
    const providers = loadOAuthProviders(
      new URL("../oauth-providers.yaml", import.meta.url).pathname,
    );
    const readwise = findOAuthProvider(providers, "readwise");
    expect(readwise).toBeDefined();
    expect(readwise?.authorizationEndpoint).toBe("https://readwise.io/o/authorize/");
    expect(readwise?.tokenEndpoint).toBe("https://readwise.io/o/token/");
    expect(readwise?.registrationEndpoint).toBe("https://readwise.io/o/register/");
    expect(readwise?.mcpUrl).toBe("https://mcp2.readwise.io/mcp");
    expect(readwise?.clientAuth).toBe("dynamic");
  });

  it("findOAuthProvider returns undefined for an unknown id", () => {
    const providers = loadOAuthProviders(
      new URL("../oauth-providers.yaml", import.meta.url).pathname,
    );
    expect(findOAuthProvider(providers, "does-not-exist")).toBeUndefined();
  });
});
