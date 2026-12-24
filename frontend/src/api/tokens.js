import api from "./http";

export const getApiTokens = () =>
  api.get("/api/tokens").then((r) => r.data);

export const createApiToken = (data) =>
  api.post("/api/tokens", data).then((r) => r.data);

export const revokeApiToken = (id) =>
  api.delete(`/api/tokens/${id}`).then((r) => r.data);
