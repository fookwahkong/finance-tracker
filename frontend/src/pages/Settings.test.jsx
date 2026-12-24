import { screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderWithClient, createTestQueryClient } from "../testUtils";

const signOut = vi.fn();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ signOut, session: {}, loading: false, signInDemo: vi.fn() }),
}));
const getCategories = vi.fn().mockResolvedValue([]);
const updateCategoryType = vi.fn().mockResolvedValue({ id: "c1", name: "Bonus", type: "income" });
vi.mock("../api/client", () => ({
  getCategories: (...args) => getCategories(...args),
  createCategory: vi.fn(),
  deleteCategory: vi.fn(),
  updateCategoryType: (...args) => updateCategoryType(...args),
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
const clearMerchantRules = vi.fn().mockResolvedValue({ deleted: 2 });
vi.mock("../api/merchantRules", () => ({
  getMerchantRules: (...args) => getMerchantRules(...args),
  upsertMerchantRule: vi.fn(),
  deleteMerchantRule: vi.fn(),
  clearMerchantRules: (...args) => clearMerchantRules(...args),
  seedMerchantRules: (...args) => seedMerchantRules(...args),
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
    getCategories.mockResolvedValue([]);
    updateCategoryType.mockReset();
    getApiTokens.mockResolvedValue({ tokens: [], migrated: true });
    createApiToken.mockReset();
    revokeApiToken.mockReset();
    getMerchantRules.mockResolvedValue({ rules: [], migrated: true });
    clearMerchantRules.mockReset();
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

  it("renders Expenditure and Income categories separately and switches category type", async () => {
    getCategories.mockResolvedValue([
      { id: "c1", name: "Food & Drink", type: "expense" },
      { id: "c2", name: "Salary", type: "income" },
    ]);
    updateCategoryType.mockResolvedValue({ id: "c1", name: "Food & Drink", type: "income" });

    renderWithClient(<Settings />);
    expect(await screen.findByText("Expenditure (1)")).toBeInTheDocument();
    expect(screen.getByText("Income (1)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /move food & drink to income/i }));
    await waitFor(() => expect(updateCategoryType).toHaveBeenCalledWith("c1", "income"));
  });

  it("renders simplified Shop Memory without Apply to past and supports Clear all", async () => {
    getMerchantRules.mockResolvedValue({
      migrated: true,
      rules: [
        {
          id: "r1",
          merchant_key: "fairprice",
          display_name: "FairPrice",
          match_type: "exact",
          category: "Groceries",
        },
      ],
    });
    clearMerchantRules.mockResolvedValue({ deleted: 1 });

    renderWithClient(<Settings />);
    expect(await screen.findByText("FairPrice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /apply to past/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /clear all/i }));
    const confirmButtons = await screen.findAllByRole("button", { name: /^clear all$/i });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(clearMerchantRules).toHaveBeenCalledTimes(1));
  });
});
