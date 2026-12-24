const axios = require("axios");

/**
 * Shared client for calling the Python FastAPI AI Agent microservice.
 * Reads AI_AGENT_URL at call time (never frozen at module import) and attaches
 * X-Internal-Key when AI_AGENT_INTERNAL_KEY is configured.
 */
function getBaseUrl() {
  const base = (process.env.AI_AGENT_URL || "").trim().replace(/\/+$/, "");
  if (!base) {
    throw new Error("AI_AGENT_URL is not configured in environment");
  }
  return base;
}

function getHeaders() {
  const headers = { "Content-Type": "application/json" };
  const key = (process.env.AI_AGENT_INTERNAL_KEY || "").trim();
  if (key) headers["X-Internal-Key"] = key;
  return headers;
}

async function aiPost(endpoint, payload, timeout = 60000) {
  return axios.post(`${getBaseUrl()}${endpoint}`, payload, {
    headers: getHeaders(),
    timeout,
  });
}

async function aiDelete(endpoint, timeout = 15000) {
  return axios.delete(`${getBaseUrl()}${endpoint}`, {
    headers: getHeaders(),
    timeout,
  });
}

module.exports = { aiPost, aiDelete };
