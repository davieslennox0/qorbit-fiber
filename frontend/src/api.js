const BASE = '/api';

async function request(path) {
  const res = await fetch(`${BASE}${path}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `${path} failed with status ${res.status}`);
    err.data = data;
    throw err;
  }
  return data;
}

const api = {
  health: () => request('/health'),
  stats: () => request('/stats'),
  receipts: () => request('/receipts'),
  anchors: () => request('/anchors'),
  verifyReceipt: (id) => request(`/receipts/${id}/verify`),
  agentInfo: () => fetch('/.well-known/agent.json').then((r) => r.json()),
};

export default api;
