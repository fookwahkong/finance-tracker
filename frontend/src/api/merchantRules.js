import api from "./http";

export const getMerchantRules = () =>
  api.get("/api/merchant-rules").then((r) => r.data);

export const upsertMerchantRule = (data) =>
  api.put("/api/merchant-rules", data).then((r) => r.data);

export const deleteMerchantRule = (id) =>
  api.delete(`/api/merchant-rules/${id}`);

export const clearMerchantRules = () =>
  api.delete("/api/merchant-rules").then((r) => r.data);

export const seedMerchantRules = () =>
  api.post("/api/merchant-rules/seed").then((r) => r.data);

export const applyMerchantRule = (id, { rename_items = false } = {}) =>
  api.post(`/api/merchant-rules/${id}/apply`, { rename_items }).then((r) => r.data);
