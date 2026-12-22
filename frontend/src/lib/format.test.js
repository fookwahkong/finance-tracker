import { describe, it, expect } from "vitest";
import {
  money,
  sgd,
  usd,
  signed,
  signedForeign,
  foreignMoney,
  currentMonth,
  roundCents,
} from "./format";

describe("format currency and timezone helpers", () => {
  it("formats canonical SGD with S$ prefix and 2 decimals", () => {
    expect(money(1254.95)).toBe("S$1,254.95");
    expect(sgd(1254.95)).toBe("S$1,254.95");
    expect(signed(3000)).toBe("+S$3,000.00");
    expect(signed(-150)).toBe("−S$150.00");
  });

  it("formats foreign currencies with explicit currency symbols", () => {
    expect(usd(242.18)).toBe("US$242.18");
    expect(foreignMoney(30, "CNY")).toBe("CN¥30.00");
    expect(signedForeign(-30, "CNY")).toBe("−CN¥30.00");
    expect(signedForeign(12.5, "USD")).toBe("+US$12.50");
  });

  it("uses local year and month rather than UTC in currentMonth()", () => {
    const localFirst = new Date(2026, 11, 1, 0, 15, 0); // Dec 1 local time
    expect(currentMonth(localFirst)).toBe("2026-12");
  });

  it("rounds cents cleanly without float artifacts", () => {
    expect(roundCents(0.1 + 0.2)).toBe(0.3);
    expect(roundCents(1.005)).toBe(1.01);
  });
});
