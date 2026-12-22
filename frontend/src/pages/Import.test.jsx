import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { renderWithClient, createTestQueryClient } from "../testUtils";

const getCategories = vi.fn().mockResolvedValue([{ id: "c1", name: "Food" }]);
const getTransactions = vi.fn().mockResolvedValue([
  { id: "tx-1", date: "2026-08-01", item: "Kopitiam Lunch", amount: -6.8 },
]);
const parseStatement = vi.fn();

vi.mock("../api/client", () => ({
  getCategories: (...args) => getCategories(...args),
  getTransactions: (...args) => getTransactions(...args),
  parseStatement: (...args) => parseStatement(...args),
  importStatement: vi.fn(),
}));

import Import from "./Import";

describe("Import", () => {
  it("reuses cached categories across remounts instead of refetching", async () => {
    getCategories.mockClear();
    const client = createTestQueryClient();
    const { unmount } = renderWithClient(<Import />, client);
    await screen.findByText(/import statement/i);

    unmount();
    renderWithClient(<Import />, client);
    await screen.findByText(/import statement/i);

    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  it("flags and unchecks possible duplicate rows already present in records", async () => {
    parseStatement.mockResolvedValue({
      rows: [
        { date: "2026-08-01", item: "kopitiam  lunch", amount: -6.8, source: "card", suggested_category: "Food" },
        { date: "2026-08-02", item: "MRT top-up", amount: -20.0, source: "card", suggested_category: "Transport" },
      ],
    });
    const client = createTestQueryClient();
    renderWithClient(<Import />, client);
    await screen.findByText(/import statement/i);
    await waitFor(() => expect(getTransactions).toHaveBeenCalled());

    const fileInput = document.querySelector('input[type="file"]');
    const file = new File(["pdf"], "dbs.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText(/possible duplicate/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/include kopitiam\s+lunch/i)).not.toBeChecked();
    expect(screen.getByLabelText(/include mrt top-up/i)).toBeChecked();
  });
});
