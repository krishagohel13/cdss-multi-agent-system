const API_BASE = (
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000"
).replace(/\/+$/, "");

async function parseJsonResponse(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: text || `HTTP ${res.status}` };
  }
  if (!res.ok) {
    throw new Error(data?.detail || data?.message || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

export async function fetchHealth() {
  const res = await fetch(`${API_BASE}/health`);
  return parseJsonResponse(res);
}

export async function fetchCases() {
  const res = await fetch(`${API_BASE}/cases`);
  return parseJsonResponse(res);
}

export async function fetchCaseDetail(caseId) {
  const res = await fetch(`${API_BASE}/cases/${encodeURIComponent(caseId)}`);
  return parseJsonResponse(res);
}

export async function analyzeCase({
  file,
  patientId,
  caseId,
  requestType,
  jurisdiction,
  sendToN8n,
}) {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("patient_id", patientId || "PATIENT_001");
  formData.append("case_id", caseId || "");
  formData.append("request_type", requestType || "clinical_analysis");
  formData.append("jurisdiction", jurisdiction || "India");
  formData.append("send_to_n8n", sendToN8n ? "true" : "false");

  const res = await fetch(`${API_BASE}/cases/analyze`, {
    method: "POST",
    body: formData,
  });
  return parseJsonResponse(res);
}

export async function submitClinicianReview(
  caseId,
  { reviewerId, decision, clinicianNotes }
) {
  const res = await fetch(
    `${API_BASE}/cases/${encodeURIComponent(caseId)}/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reviewer_id: reviewerId,
        decision,
        clinician_notes: clinicianNotes,
        annotations: [],
      }),
    }
  );
  return parseJsonResponse(res);
}

export async function fetchRagStatus() {
  const [healthRes, statsRes] = await Promise.all([
    fetch(`${API_BASE}/rag/health`),
    fetch(`${API_BASE}/rag/stats`),
  ]);
  const [health, stats] = await Promise.all([
    parseJsonResponse(healthRes),
    parseJsonResponse(statsRes),
  ]);
  return { health, stats };
}

export async function searchRagKnowledge({ query, nResults = 3 }) {
  const res = await fetch(`${API_BASE}/rag/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query,
      n_results: Number(nResults) || 3,
    }),
  });
  return parseJsonResponse(res);
}

export async function fetchRagSources(reviewKey) {
  const res = await fetch(`${API_BASE}/rag/sources`, {
    headers: {
      "X-RAG-Review-Key": reviewKey,
    },
  });
  return parseJsonResponse(res);
}

export async function uploadRagSource({
  file,
  sourceTitle,
  issuingOrganization,
  publicationDate,
  sourceUrl,
  documentType,
  reviewKey,
}) {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("source_title", sourceTitle);
  formData.append("issuing_organization", issuingOrganization);
  formData.append("publication_date", publicationDate);
  formData.append("source_url", sourceUrl);
  formData.append("document_type", documentType);

  const res = await fetch(`${API_BASE}/rag/sources/upload`, {
    method: "POST",
    headers: {
      "X-RAG-Review-Key": reviewKey,
    },
    body: formData,
  });
  return parseJsonResponse(res);
}

export async function reviewRagSource(sourceId, approvalStatus, reviewKey) {
  const res = await fetch(
    `${API_BASE}/rag/sources/${encodeURIComponent(sourceId)}/approval`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-RAG-Review-Key": reviewKey,
      },
      body: JSON.stringify({
        approval_status: approvalStatus,
      }),
    }
  );
  return parseJsonResponse(res);
}

export { API_BASE };
