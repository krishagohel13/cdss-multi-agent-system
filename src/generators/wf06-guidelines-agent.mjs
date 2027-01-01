import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  connect,
  createWorkflowSkeleton,
  makeCode,
  makeExecuteTrigger,
  makeStickyNote,
} from '../lib/n8n-builders.mjs';

export function buildWf06GuidelinesAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.guidelinesAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Guidelines Agent Overview',
      content:
        '### WF_06 Guidelines Agent (Curated Repository)\nRetrieves versioned clinical guideline metadata (WHO, NICE, NCCN, ESMO) and flags jurisdiction/population applicability and access limits.',
      position: [40, 40],
      width: 520,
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
        { name: 'clinical_topic', type: 'string' },
        { name: 'jurisdiction', type: 'string' },
        { name: 'population', type: 'string' },
        { name: 'rag_reference_evidence', type: 'array' },
      ],
      position: [80, 260],
    })
  );

  const guidelinesCode = `
const input = $input.first().json || {};
const workflowId = input.workflow_id || 'WF-UNKNOWN';
const caseId = input.case_id || 'CASE-UNKNOWN';
const patientId = input.patient_id || 'PATIENT-UNKNOWN';
const topic = String(input.clinical_topic || '').toLowerCase();
const jurisdiction = String(input.jurisdiction || 'India / International').trim();
const population = String(input.population || 'Adult').trim();

// Curated, versioned guideline metadata repository (Section 8.2 of CDSS Guide)
// Note: Full copyrighted guideline text is not invented; access_status flags whether passage verification is available.
const GUIDELINE_REPOSITORY = [
  {
    source_id: 'GUIDELINE:NICE-NG12-2023',
    issuing_organization: 'NICE',
    title: 'Suspected cancer: recognition and referral (NG12)',
    disease_topic: 'lung lesion pulmonary nodule respiratory chest imaging',
    jurisdiction: 'UK (reference benchmark; verify local Indian/institutional adoption)',
    target_population: 'Adults aged 40 and over with respiratory findings or abnormal chest imaging',
    version: 'NG12 (updated 2023)',
    publication_date: '2023-10-01',
    section: '1.1 Lung and pleural cancers',
    url: 'https://www.nice.org.uk/guidance/ng12',
    access_status: 'public_guidance_summary_available',
    passage: 'Consider urgent chest CT or two-week specialist respiratory assessment when chest imaging shows a suspicious lung lesion in adults, interpreted in clinical context.',
  },
  {
    source_id: 'GUIDELINE:NCCN-NSCLC-PULM-NODULE',
    issuing_organization: 'NCCN',
    title: 'NCCN Clinical Practice Guidelines: Non-Small Cell Lung Cancer / Pulmonary Nodules',
    disease_topic: 'lung lesion pulmonary nodule chest ct',
    jurisdiction: 'United States (external reference; check regional applicability)',
    target_population: 'Adult patients with incidental or suspicious pulmonary lesions',
    version: 'License-gated external guideline',
    publication_date: '2025-01-01',
    section: 'Evaluation of Solid/Subsolid Pulmonary Nodules',
    url: 'https://www.nccn.org/guidelines/category_1',
    access_status: 'login_or_license_required_inaccessible',
    passage: 'Inaccessible behind NCCN registration/license; must not be paraphrased or treated as verified without authorized access.',
  },
  {
    source_id: 'GUIDELINE:WHO-DIABETES-PEN',
    issuing_organization: 'WHO',
    title: 'WHO Package of Essential Noncommunicable (PEN) Disease Interventions: Type 2 Diabetes',
    disease_topic: 'diabetes hba1c hyperglycemia endocrine metabolic',
    jurisdiction: 'Global / WHO Member States',
    target_population: 'Adult primary care patients',
    version: 'WHO PEN 2020',
    publication_date: '2020-09-01',
    section: 'Management of Type 2 Diabetes',
    url: 'https://www.who.int/publications/i/item/who-package-of-essential-noncommunicable-(pen)-disease-interventions-for-primary-health-care',
    access_status: 'public_guidance_summary_available',
    passage: 'Monitor glycemic control trends and screen for microvascular/renal complications according to resource-appropriate primary care protocols.',
  },
];

const ragItems = Array.isArray(input.rag_reference_evidence) ? input.rag_reference_evidence : [];
const ragCandidates = ragItems
  .filter((item) =>
    item &&
    item.approval_status === 'approved' &&
    item.document_type !== 'synthetic_test' &&
    typeof item.reference_text === 'string' &&
    item.reference_text.trim().length > 0 &&
    typeof item.source_id === 'string' &&
    /^[a-f0-9]{64}$/i.test(item.source_id) &&
    typeof item.record_id === 'string' &&
    item.record_id.trim().length > 0 &&
    typeof item.source_url === 'string' &&
    /^https:\\/\\/\\S+$/i.test(item.source_url) &&
    Number.isInteger(Number(item.page_number)) &&
    Number(item.page_number) >= 1 &&
    typeof item.issuing_organization === 'string' &&
    item.issuing_organization.trim().length > 0 &&
    typeof item.source_title === 'string' &&
    item.source_title.trim().length > 0
  )
  .map((item) => {
    const shortId = String(item.source_id || 'LOCAL').slice(0, 12);
    const pageNum = item.page_number ?? 1;
    return {
      source_id: 'RAG:' + shortId + ':p' + pageNum,
      rag_source_id: item.source_id || null,
      rag_record_id: item.record_id,
      approval_status: item.approval_status,
      document_type: item.document_type,
      provenance_eligible: true,
      issuing_organization: item.issuing_organization || 'Approved Local RAG Source',
      title: item.source_title || 'Approved Clinical Reference',
      disease_topic: 'approved_local_rag_retrieval',
      jurisdiction: jurisdiction,
      target_population: population,
      version: 'Approved RAG (' + (item.publication_date || 'undated') + ')',
      publication_date: item.publication_date || 'Unknown',
      section: 'Page ' + pageNum + ' (' + (item.document_type || 'guideline') + ')',
      url: item.source_url || '',
      access_status: 'approved_rag_passage_retrieved',
      passage: item.reference_text,
      similarity_distance: item.distance ?? null,
      applicability_check: {
        requested_jurisdiction: jurisdiction,
        requested_population: population,
        jurisdiction_match: 'approved_local_rag_source',
      },
    };
  });

const topicTokens = topic.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
const curatedMatched = GUIDELINE_REPOSITORY.filter((g) => {
  if (topicTokens.length === 0) return true;
  const hay = (g.disease_topic + ' ' + g.title).toLowerCase();
  return topicTokens.some((tok) => hay.includes(tok));
}).map((g) => ({
  ...g,
  approval_status: 'not_applicable',
  provenance_eligible: false,
  applicability_check: {
    requested_jurisdiction: jurisdiction,
    requested_population: population,
    jurisdiction_match: g.jurisdiction.toLowerCase().includes('india') || g.jurisdiction.toLowerCase().includes('global')
      ? 'direct_or_global'
      : 'external_benchmark_requires_local_adaptation',
  },
}));

const matched = [...ragCandidates, ...curatedMatched];

return [{
  json: {
    workflow_id: workflowId,
    case_id: caseId,
    patient_id: patientId,
    agent_name: 'guidelines',
    status: matched.length > 0 ? 'success' : 'partial',
    data: {
      clinical_topic: input.clinical_topic || '',
      requested_jurisdiction: jurisdiction,
      requested_population: population,
      rag_chunks_count: ragCandidates.length,
      guideline_candidates: matched,
      total_matched: matched.length,
    },
    errors: [],
    metadata: {
      created_at: new Date().toISOString(),
      source_references: matched.map((m) => m.source_id),
    },
  },
}];
`.trim();

  addNode(
    wf,
    makeCode({
      name: 'Query Curated Guideline Repository',
      jsCode: guidelinesCode,
      position: [380, 260],
      notes: 'Separates curated guideline metadata from literature search per CDSS Guide Section 8.2.',
    })
  );

  connect(wf, 'When Executed by Another Workflow', 'Query Curated Guideline Repository');

  return wf;
}
