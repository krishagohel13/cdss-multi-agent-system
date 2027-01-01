import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  addGeminiStructuredAgent,
  connect,
  createWorkflowSkeleton,
  makeCode,
  makeExecuteTrigger,
  makeIfBoolean,
  makeSet,
  makeStickyNote,
} from '../lib/n8n-builders.mjs';

export function buildWf02DocumentAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.documentAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Document Agent Overview',
      content:
        '### WF_02 Document Agent + Embedded Privacy Gate\nExtracts clinical facts, normalizes age bands, runs deterministic PII checks (privacy-rules-v1.0), and blocks external LLM calls if identifiers remain.',
      position: [40, 20],
      width: 540,
      height: 140,
      color: 5,
    })
  );

  addNode(
    wf,
    makeExecuteTrigger({
      inputs: [
        { name: 'workflow_id', type: 'string' },
        { name: 'case_id', type: 'string' },
        { name: 'patient_id', type: 'string' },
        { name: 'clinical_document', type: 'object' },
        { name: 'patient', type: 'object' },
      ],
      position: [80, 280],
    })
  );

  const privacyGateCode = `
const input = $input.first().json || {};
const workflowId = input.workflow_id || 'WF-UNKNOWN';
const caseId = input.case_id || 'CASE-UNKNOWN';
const patientId = input.patient_id || 'PATIENT-UNKNOWN';
const doc = input.clinical_document || {};
const patient = input.patient || {};

// Collect all text fields from document for deterministic identifier scanning
const textParts = [
  doc.document_type,
  doc.finding,
  doc.summary,
  doc.text,
  doc.raw_text,
  doc.notes,
].filter(Boolean).map(String);
const combinedText = textParts.join(' | ');

const detectedCategories = [];

// 1. Disallowed direct identity fields in patient object (pseudonymous workflow must not carry direct PII)
const forbiddenPatientKeys = ['name', 'full_name', 'first_name', 'last_name', 'phone', 'mobile', 'email', 'address', 'dob', 'date_of_birth', 'ssn', 'aadhaar', 'pan', 'mrn', 'hospital_id'];
for (const key of forbiddenPatientKeys) {
  if (patient[key] !== undefined && patient[key] !== null && String(patient[key]).trim() !== '') {
    detectedCategories.push('patient_direct_field:' + key);
  }
}

// 2. Deterministic regex patterns on document text
const patterns = [
  { category: 'email_address', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/ },
  { category: 'phone_number', regex: /(?:\\+?\\d{1,3}[\\s.-]?)?(?:\\(?\\d{3}\\)?[\\s.-]?\\d{3}[\\s.-]?\\d{4}|\\b555[-.\\s]?\\d{4}\\b|\\b[6-9]\\d{9}\\b)/ },
  { category: 'ssn_or_gov_id', regex: /\\b\\d{3}-\\d{2}-\\d{4}\\b|\\b\\d{4}\\s?\\d{4}\\s?\\d{4}\\b|\\b[A-Z]{5}\\d{4}[A-Z]\\b/ },
  { category: 'labeled_identity', regex: /(?:patient\\s*name|full\\s*name|mrn|hospital\\s*id|address|dob)\\s*[:=]\\s*[A-Za-z0-9]/i },
  { category: 'honorific_person_name', regex: /\\b(?:Mr\\.|Mrs\\.|Ms\\.|Dr\\.)\\s+[A-Z][a-z]+(?:\\s+[A-Z][a-z]+)?\\b/ },
];

for (const rule of patterns) {
  if (rule.regex.test(combinedText)) {
    detectedCategories.push(rule.category);
  }
}

// Generalize age into an age band for external LLM/research safety
let ageBand = 'unspecified';
if (typeof patient.age === 'number' && Number.isFinite(patient.age)) {
  const low = Math.floor(patient.age / 10) * 10;
  ageBand = low + '-' + (low + 9);
} else if (typeof patient.age_band === 'string' && patient.age_band.trim()) {
  ageBand = patient.age_band.trim();
}

const privacyPassed = detectedCategories.length === 0 && combinedText.trim().length > 0;
const blockReason = detectedCategories.length > 0
  ? 'Direct or indirect identifier pattern detected'
  : (combinedText.trim().length === 0 ? 'Empty clinical document content' : null);

return [{
  json: {
    workflow_id: workflowId,
    case_id: caseId,
    patient_id: patientId,
    privacy_passed: privacyPassed,
    privacy_decision: privacyPassed ? 'pass' : 'blocked',
    rule_version: '${cfg.privacyRuleVersion}',
    detected_categories: detectedCategories,
    block_reason: blockReason,
    pseudonymized_payload: {
      patient_id: patientId,
      age_band: ageBand,
      sex: patient.sex || 'unspecified',
      document_type: doc.document_type || 'unspecified',
      finding: doc.finding || '',
      summary: doc.summary || '',
      raw_text_present: Boolean(doc.raw_text || doc.text),
      combined_clinical_text: privacyPassed ? combinedText : '[REDACTED_FOR_SECURE_REVIEW]',
    },
    evaluated_at: new Date().toISOString(),
  },
}];
`.trim();

  addNode(
    wf,
    makeCode({
      name: 'Normalize & Deterministic Privacy Gate',
      jsCode: privacyGateCode,
      position: [340, 280],
      notes: 'Deterministic PII validation pass per CDSS Guide Section 6.1. Blocks external LLM calls when identifiers are detected.',
    })
  );

  addNode(
    wf,
    makeIfBoolean({
      name: 'If Privacy Gate Passed',
      leftValue: '={{ $json.privacy_passed }}',
      position: [620, 280],
    })
  );

  // Blocked branch (false) -> never calls external LLM
  addNode(
    wf,
    makeSet({
      name: 'Return Blocked Envelope',
      position: [900, 480],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: '={{ $json.workflow_id }}', type: 'string' },
        { name: 'case_id', value: '={{ $json.case_id }}', type: 'string' },
        { name: 'patient_id', value: '={{ $json.patient_id }}', type: 'string' },
        { name: 'agent_name', value: 'document_agent', type: 'string' },
        { name: 'status', value: 'blocked', type: 'string' },
        {
          name: 'data',
          value:
            '={{ ({ privacy_decision: $json.privacy_decision, rule_version: $json.rule_version, detected_categories: $json.detected_categories, block_reason: $json.block_reason, processing_destination: "secure_review_queue", external_llm_blocked: true }) }}',
          type: 'object',
        },
        {
          name: 'errors',
          value:
            '={{ ([{ code: "privacy_gate_blocked", message: $json.block_reason || "Privacy validation blocked external processing" }]) }}',
          type: 'array',
        },
        {
          name: 'metadata',
          value: '={{ ({ created_at: $now.toISO(), source_references: ["uploaded_clinical_document"] }) }}',
          type: 'object',
        },
      ],
    })
  );

  // True branch -> OpenAI Structured Extraction
  const docSchema = {
    type: 'object',
    properties: {
      document_category: { type: 'string' },
      extracted_findings: { type: 'array', items: { type: 'string' } },
      normalized_terms: { type: 'array', items: { type: 'string' } },
      temporal_markers: { type: 'array', items: { type: 'string' } },
      uncertainty_or_ocr_gaps: { type: 'array', items: { type: 'string' } },
      clinical_search_terms: { type: 'array', items: { type: 'string' } },
    },
    required: [
      'document_category',
      'extracted_findings',
      'normalized_terms',
      'temporal_markers',
      'uncertainty_or_ocr_gaps',
      'clinical_search_terms',
    ],
  };

  const { agentName } = addGeminiStructuredAgent(wf, {
    agentName: 'Document Structuring Agent',
    promptExpr:
      '={{ "Extract structured clinical facts from this pseudonymized document JSON:\\n" + JSON.stringify($json.pseudonymized_payload) }}',
    systemMessage:
      'You are the Document Structuring component of a Clinical Decision Support System. Extract ONLY facts explicitly stated in the pseudonymized input. Normalize medical terminology where safe, list any missing/unclear document details in uncertainty_or_ocr_gaps, and produce 2-4 concise PubMed search terms in clinical_search_terms. NEVER invent findings, NEVER include personal identifiers, and NEVER state a confirmed diagnosis. Return raw JSON only matching the schema.',
    outputSchema: docSchema,
    model: cfg.gemini.defaultModel,
    fixerModel: cfg.gemini.fixerModel,
    credentialId: cfg.gemini.credentialId,
    credentialName: cfg.gemini.credentialName,
    temperature: 0,
    position: [920, 180],
  });

  addNode(
    wf,
    makeSet({
      name: 'Return Document Envelope',
      position: [1260, 140],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('Normalize & Deterministic Privacy Gate').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('Normalize & Deterministic Privacy Gate').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('Normalize & Deterministic Privacy Gate').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'document_agent', type: 'string' },
        { name: 'status', value: 'success', type: 'string' },
        {
          name: 'data',
          value:
            "={{ ({ privacy_decision: 'pass', rule_version: $('Normalize & Deterministic Privacy Gate').first().json.rule_version, pseudonymized_patient: { patient_id: $('Normalize & Deterministic Privacy Gate').first().json.patient_id, age_band: $('Normalize & Deterministic Privacy Gate').first().json.pseudonymized_payload.age_band, sex: $('Normalize & Deterministic Privacy Gate').first().json.pseudonymized_payload.sex }, structured_document: $json.output }) }}",
          type: 'object',
        },
        { name: 'errors', value: '={{ [] }}', type: 'array' },
        {
          name: 'metadata',
          value: '={{ ({ created_at: $now.toISO(), source_references: ["uploaded_clinical_document"] }) }}',
          type: 'object',
        },
      ],
    })
  );

  // Fallback if OpenAI credential is missing or rate-limited -> deterministic partial envelope
  addNode(
    wf,
    makeSet({
      name: 'Return Document Partial Fallback',
      position: [1260, 340],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('Normalize & Deterministic Privacy Gate').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('Normalize & Deterministic Privacy Gate').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('Normalize & Deterministic Privacy Gate').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'document_agent', type: 'string' },
        { name: 'status', value: 'partial', type: 'string' },
        {
          name: 'data',
          value:
            "={{ ({ privacy_decision: 'pass', rule_version: $('Normalize & Deterministic Privacy Gate').first().json.rule_version, pseudonymized_patient: { patient_id: $('Normalize & Deterministic Privacy Gate').first().json.patient_id, age_band: $('Normalize & Deterministic Privacy Gate').first().json.pseudonymized_payload.age_band, sex: $('Normalize & Deterministic Privacy Gate').first().json.pseudonymized_payload.sex }, structured_document: { document_category: $('Normalize & Deterministic Privacy Gate').first().json.pseudonymized_payload.document_type, extracted_findings: [$('Normalize & Deterministic Privacy Gate').first().json.pseudonymized_payload.finding].filter(Boolean), normalized_terms: [], temporal_markers: [], uncertainty_or_ocr_gaps: ['LLM extraction unavailable; deterministic fallback used'], clinical_search_terms: [$('Normalize & Deterministic Privacy Gate').first().json.pseudonymized_payload.finding].filter(Boolean) } }) }}",
          type: 'object',
        },
        {
          name: 'errors',
          value: '={{ ([{ code: "llm_extraction_fallback", message: $json.error?.message || $json.error?.description || $json.message || ($json.error ? JSON.stringify($json.error) : "OpenAI call failed; deterministic fields returned") }]) }}',
          type: 'array',
        },
        {
          name: 'metadata',
          value: '={{ ({ created_at: $now.toISO(), source_references: ["uploaded_clinical_document"] }) }}',
          type: 'object',
        },
      ],
    })
  );

  connect(wf, 'When Executed by Another Workflow', 'Normalize & Deterministic Privacy Gate');
  connect(wf, 'Normalize & Deterministic Privacy Gate', 'If Privacy Gate Passed');
  connect(wf, 'If Privacy Gate Passed', agentName, { fromIndex: 0 });
  connect(wf, 'If Privacy Gate Passed', 'Return Blocked Envelope', { fromIndex: 1 });
  connect(wf, agentName, 'Return Document Envelope', { fromIndex: 0 });
  connect(wf, agentName, 'Return Document Partial Fallback', { fromIndex: 1 });

  return wf;
}

