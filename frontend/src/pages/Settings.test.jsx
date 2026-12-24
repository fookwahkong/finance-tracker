import { screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderWithClient, createTestQueryClient } from "../testUtils";

const signOut = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ signOut, session: {}, loading: false, signInDemo: vi.fn() }),
}));
const getCategories = vi.fn().mockResolvedValue([]);
vi.mock("../api/client", () => ({
  getCategories: (...args) => getCategories(...args),
  createCategory: vi.fn(),
  deleteCategory: vi.fn(),
  getTransactions: vi.fn().mockResolvedValue([]),
  getBudgets: vi.fn().mockResolvedValue([]),
  getSubscriptions: vi.fn().mockResolvedValue([]),
  getSavings: vi.fn().mockResolvedValue({ profile: null, goals: [], contributions: [] }),
  getNetWorth: vi.fn().mockResolvedValue([]),
}));
const getApiTokens = vi.fn().mockResolvedValue({ tokens: [], migrated: true });
const createApiToken = vi.fn();
const revokeApiToken = vi.fn();
vi.mock("../api/tokens", () => ({
  getApiTokens: (...args) => getApiTokens(...args),
  createApiToken: (...args) => createApiToken(...args),
  revokeApiToken: (...args) => revokeApiToken(...args),
}));
const getMerchantRules = vi.fn().mockResolvedValue({ rules: [], migrated: true });
const seedMerchantRules = vi.fn().mockResolvedValue({ created: 3, rules: [] });
vi.mock("../api/merchantRules", () => ({
  getMerchantRules: (...args) => getMerchantRules(...args),
  upsertMerchantRule: vi.fn(),
  deleteMerchantRule: vi.fn(),
  seedMerchantRules: (...args) => seedMerchantRules(...args),
  applyMerchantRule: vi.fn(),
}));
vi.mock("../api/accounts", () => ({
  getAccounts: vi.fn().mockResolvedValue({ accounts: [], snapshots: [], migrated: true }),
}));
vi.mock("../api/claims", () => ({ getClaims: vi.fn().mockResolvedValue([]) }));
vi.mock("../api/travel", () => ({ getTravelGroups: vi.fn().mockResolvedValue([]) }));
vi.mock("../api/investments", () => ({ getInvestTransactions: vi.fn().mockResolvedValue([]) }));

import Settings from "./Settings";

describe("Settings", () => {
  beforeEach(() => {
    getApiTokens.mockResolvedValue({ tokens: [], migrated: true });
    createApiToken.mockReset();
    revokeApiToken.mockReset();
  });

  it("has a Sign out button that signs the user out", async () => {
    renderWithClient(<Settings />);
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    await waitFor(() => expect(signOut).toHaveBeenCalled());
  });

  it("reuses cached categories across remounts instead of refetching", async () => {
    getCategories.mockClear();
    const client = createTestQueryClient();
    const { unmount } = renderWithClient(<Settings />, client);
    await screen.findByText(/no categories yet/i);

    unmount();
    renderWithClient(<Settings />, client);
    await screen.findByText(/no categories yet/i);

    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  it("creates an API token and displays the raw secret once", async () => {
    createApiToken.mockResolvedValue({
      id: "tok-1",
      name: "iPhone Widget",
      token_prefix: "ft_demo",
      scopes: ["widget:read"],
      token: "ft_demo_tok",
      created_at: "2026-08-12T00:00:00Z",
      revoked_at: null,
      expires_at: null,
      last_used_at: null,
    });
    renderWithClient(<Settings />);
    await screen.findByText(/no api tokens yet/i);

    fireEvent.change(screen.getByLabelText(/api token name/i), {
      target: { value: "iPhone Widget" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create token/i }));

    expect(await screen.findByText("ft_demo_tok")).toBeInTheDocument();
    expect(createApiToken).toHaveBeenCalledWith({
      name: "iPhone Widget",
      scopes: ["widget:read"],
    });
  });

  it("revokes an active API token after confirmation", async () => {
    getApiTokens.mockResolvedValue({
      migrated: true,
      tokens: [
        {
          id: "tok-2",
          name: "Android KWGT",
          token_prefix: "ft_test",
          scopes: ["widget:read"],
          created_at: "2026-08-12T00:00:00Z",
          revoked_at: null,
          expires_at: null,
          last_used_at: null,
        },
      ],
    });
    revokeApiToken.mockResolvedValue({ id: "tok-2", revoked_at: "2026-08-13T00:00:00Z" });

    renderWithClient(<Settings />);
    const revokeBtn = await screen.findByRole("button", { name: /revoke android kwgt/i });
    fireEvent.click(revokeBtn);

    const confirmBtn = await screen.findByRole("button", { name: /^revoke$/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(revokeApiToken).toHaveBeenCalledWith("tok-2"));
  });
});
