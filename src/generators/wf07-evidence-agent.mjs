import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  addGeminiStructuredAgent,
  connect,
  createWorkflowSkeleton,
  makeCode,
  makeExecuteTrigger,
  makeSet,
  makeStickyNote,
} from '../lib/n8n-builders.mjs';

export function buildWf07EvidenceAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.evidenceAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Evidence Agent Overview',
      content:
        '### WF_07 Evidence Agent (Quality Gate)\nVerifies candidate claims against retrieved sources using exact 5-level vocabulary (Supported, Partially supported, Unsupported, Conflicting, Not verified) + deterministic source ID gate.',
      position: [40, 20],
      width: 620,
      height: 140,
      color: 3,
    })
  );

  addNode(
    wf,
    makeExecuteTrigger({
      inputs: [
        { name: 'workflow_id', type: 'string' },
        { name: 'case_id', type: 'string' },
        { name: 'patient_id', type: 'string' },
        { name: 'clinical_analysis', type: 'object' },
        { name: 'research_result', type: 'object' },
        { name: 'guidelines_result', type: 'object' },
      ],
      position: [60, 260],
    })
  );

  addNode(
    wf,
    makeCode({
      name: 'Prepare Verifiable Source Index',
      position: [320, 260],
      jsCode: `
const input = $input.first().json || {};
const research = input.research_result || {};
const guidelines = input.guidelines_result || {};

const studies = Array.isArray(research.data?.candidate_studies) ? research.data.candidate_studies : [];
const guideList = Array.isArray(guidelines.data?.guideline_candidates) ? guidelines.data.guideline_candidates : [];

const eligibleGuidelines = guideList.filter((g) =>
  g &&
  g.provenance_eligible === true &&
  g.approval_status === 'approved' &&
  g.document_type !== 'synthetic_test' &&
  g.access_status === 'approved_rag_passage_retrieved' &&
  typeof g.source_id === 'string' && g.source_id.startsWith('RAG:') &&
  typeof g.rag_source_id === 'string' && /^[a-f0-9]{64}$/i.test(g.rag_source_id) &&
  typeof g.rag_record_id === 'string' && g.rag_record_id.trim().length > 0 &&
  typeof g.passage === 'string' && g.passage.trim().length > 0 &&
  typeof g.url === 'string' && /^https:\\/\\/\\S+$/i.test(g.url) &&
  typeof g.issuing_organization === 'string' && g.issuing_organization.trim().length > 0 &&
  typeof g.title === 'string' && g.title.trim().length > 0 &&
  Number.isInteger(Number(String(g.section || '').match(/Page\\s+(\\d+)/i)?.[1])) &&
  Number(String(g.section || '').match(/Page\\s+(\\d+)/i)?.[1]) >= 1
);

const sourceMap = {};
for (const g of eligibleGuidelines) sourceMap[g.source_id] = g;

const validSourceIds = Object.keys(sourceMap);
const upstreamWarnings = [];

if (research.status === 'failed') upstreamWarnings.push('Medical Research Agent failed; PubMed evidence unavailable.');
if (studies.length > 0) upstreamWarnings.push('PubMed metadata is research context only and cannot verify claims.');
if (eligibleGuidelines.length === 0) upstreamWarnings.push('No eligible approved non-synthetic RAG passages retrieved; recommendation evidence gate must block.');
if (guidelines.status === 'failed') upstreamWarnings.push('Guidelines Agent failed; guideline evidence unavailable.');

return [{
  json: {
    workflow_id: input.workflow_id || 'WF-UNKNOWN',
    case_id: input.case_id || 'CASE-UNKNOWN',
    patient_id: input.patient_id || 'PATIENT-UNKNOWN',
    clinical_analysis: input.clinical_analysis || {},
    studies,
    guidelines: guideList,
    eligible_guidelines: eligibleGuidelines,
    valid_source_ids: validSourceIds,
    source_map: sourceMap,
    upstream_warnings: upstreamWarnings,
  },
}];
      `.trim(),
    })
  );

  const evidenceSchema = {
    type: 'object',
    properties: {
      claim_verifications: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            claim: { type: 'string' },
            source_id: { type: 'string' },
            supporting_passage_or_location: { type: 'string' },
            source_version_or_date: { type: 'string' },
            population_and_context: { type: 'string' },
            verification_status: {
              type: 'string',
              enum: ['Supported', 'Partially supported', 'Unsupported', 'Conflicting', 'Not verified'],
            },
            caveat: { type: 'string' },
          },
          required: [
            'claim',
            'source_id',
            'supporting_passage_or_location',
            'source_version_or_date',
            'population_and_context',
            'verification_status',
            'caveat',
          ],
        },
      },
      overall_evidence_notes: { type: 'string' },
    },
    required: ['claim_verifications', 'overall_evidence_notes'],
  };

  const { agentName } = addGeminiStructuredAgent(wf, {
    agentName: 'Evidence Verification Agent',
    promptExpr:
      '={{ "Verify claims from this clinical analysis against ONLY the retrieved studies and guidelines below.\\n\\nValid source_ids: " + JSON.stringify($json.valid_source_ids) + "\\n\\nClinical Analysis:\\n" + JSON.stringify($json.clinical_analysis) + "\\n\\nRetrieved PubMed Studies:\\n" + JSON.stringify($json.studies) + "\\n\\nRetrieved Guidelines:\\n" + JSON.stringify($json.guidelines) }}',
    systemMessage:
      'You are the Evidence Agent (quality gate) in a Clinical Decision Support System. Check each material clinical observation/question against ONLY the retrieved sources provided in the prompt. Rules: (1) Use ONLY exact source_id values from valid_source_ids, or "NONE" if no source exists. (2) Classify each item strictly using one of: "Supported", "Partially supported", "Unsupported", "Conflicting", "Not verified". (3) If a source has access_status indicating login/license required or summary_only/metadata_only without full passage verification, you MUST NOT mark it "Supported" â€” mark it "Partially supported" or "Not verified" and explain the limitation in caveat. (4) NEVER invent citations or passages. Output raw JSON only matching the schema.',
    outputSchema: evidenceSchema,
    model: cfg.gemini.defaultModel,
    fixerModel: cfg.gemini.fixerModel,
    credentialId: cfg.gemini.credentialId,
    credentialName: cfg.gemini.credentialName,
    temperature: 0.1,
    position: [640, 220],
  });

  // Deterministic provenance validator: never rely solely on LLM for citation integrity (PDF Section 9)
  addNode(
    wf,
    makeCode({
      name: 'Deterministic Provenance Gate',
      position: [1000, 140],
      notes: 'Verifies every cited source_id actually exists in retrieved sources and enforces access_status limits.',
      jsCode: `
const idx = $('Prepare Verifiable Source Index').first().json;
const llmOut = $input.first().json.output || {};
const validSet = new Set(idx.valid_source_ids || []);
const sourceMap = idx.source_map || {};
const now = new Date().toISOString();

const checked = (Array.isArray(llmOut.claim_verifications) ? llmOut.claim_verifications : []).map((item) => {
  const sid = String(item.source_id || 'NONE');
  const srcObj = validSet.has(sid) ? sourceMap[sid] : null;

  const exists = Boolean(
    srcObj &&
    srcObj.provenance_eligible === true &&
    srcObj.approval_status === 'approved' &&
    srcObj.document_type !== 'synthetic_test' &&
    srcObj.access_status === 'approved_rag_passage_retrieved' &&
    typeof srcObj.passage === 'string' &&
    srcObj.passage.trim().length > 0
  );

  let status = 'Not verified';
  let caveat = item.caveat || '';

  if (!exists) {
    caveat = ('Deterministic provenance gate: source is not an eligible approved retrieved RAG passage. ' + caveat).trim();
  } else if (item.verification_status === 'Supported') {
    status = 'Supported';
  } else if (item.verification_status === 'Partially supported') {
    status = 'Partially supported';
  } else {
    caveat = ('Source is eligible, but the claim was not assessed as supported. ' + caveat).trim();
  }

  return {
    ...item,
    source_id: exists ? sid : 'NONE',
    provenance_verified: exists,
    verification_status: status,
    verified_at: now,
    caveat,
  };
});

const verifiedRefs = [...new Set(checked.filter((c) => c.provenance_verified === true).map((c) => c.source_id))];

return [{
  json: {
    workflow_id: idx.workflow_id,
    case_id: idx.case_id,
    patient_id: idx.patient_id,
    agent_name: 'evidence_verification',
    status: idx.eligible_guidelines.length > 0 ? 'success' : 'partial',
    data: {
      claim_verifications: checked,
      overall_evidence_notes: llmOut.overall_evidence_notes || '',
      upstream_source_warnings: idx.upstream_warnings,
    },
    errors: [],
    metadata: {
      created_at: now,
      source_references: verifiedRefs,
    },
  },
}];
      `.trim(),
    })
  );

  addNode(
    wf,
    makeSet({
      name: 'Return Evidence Failed Envelope',
      position: [1000, 360],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('Prepare Verifiable Source Index').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('Prepare Verifiable Source Index').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('Prepare Verifiable Source Index').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'evidence_verification', type: 'string' },
        { name: 'status', value: 'failed', type: 'string' },
        {
          name: 'data',
          value:
            "={{ ({ claim_verifications: [], overall_evidence_notes: 'Evidence verification LLM unavailable.', upstream_source_warnings: $('Prepare Verifiable Source Index').first().json.upstream_warnings }) }}",
          type: 'object',
        },
        {
          name: 'errors',
          value: '={{ ([{ code: "evidence_verification_error", message: $json.error?.message || $json.error?.description || $json.message || ($json.error ? JSON.stringify($json.error) : "Evidence verification call failed") }]) }}',
          type: 'array',
        },
        {
          name: 'metadata',
          value: '={{ ({ created_at: $now.toISO(), source_references: [] }) }}',
          type: 'object',
        },
      ],
    })
  );

  connect(wf, 'When Executed by Another Workflow', 'Prepare Verifiable Source Index');
  connect(wf, 'Prepare Verifiable Source Index', agentName);
  connect(wf, agentName, 'Deterministic Provenance Gate', { fromIndex: 0 });
  connect(wf, agentName, 'Return Evidence Failed Envelope', { fromIndex: 1 });

  return wf;
}

