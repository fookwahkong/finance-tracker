// @ts-check
import http from "./http";

/** @returns {Promise<import("../types/finance").AccountsWorkspace>} */
export const getAccounts = () => http.get("/api/accounts").then((r) => r.data);

/** @param {{ name: string, type: import("../types/finance").AccountType, currency?: string, reconciled_balance: number, reconciled_date?: string }} payload */
export const createAccount = (payload) => http.post("/api/accounts", payload).then((r) => r.data);

/** @param {string} id @param {Partial<import("../types/finance").Account>} payload */
export const updateAccount = (id, payload) => http.put(`/api/accounts/${id}`, payload).then((r) => r.data);

/** @param {string} id @param {{ reconciled_balance: number, reconciled_date?: string }} payload */
export const reconcileAccount = (id, payload) => http.post(`/api/accounts/${id}/reconcile`, payload).then((r) => r.data);

/** @param {string} id */
export const deleteAccount = (id) => http.delete(`/api/accounts/${id}`);

/** @param {{ date: string, from_account_id: string, to_account_id: string, amount: number, note?: string }} payload */
export const createTransfer = (payload) => http.post("/api/accounts/transfers", payload).then((r) => r.data);

/** @param {import("../types/finance").NetWorthSnapshot} payload */
export const upsertNetWorthSnapshot = (payload) => http.put("/api/accounts/snapshots", payload).then((r) => r.data);

/** @param {string} [month] @returns {Promise<{ month: string, items: import("../types/finance").SubscriptionReconciliationItem[] }>} */
export const getSubscriptionReconciliation = (month) =>
  http.get("/api/subscriptions/reconcile", { params: month ? { month } : {} }).then((r) => r.data);
