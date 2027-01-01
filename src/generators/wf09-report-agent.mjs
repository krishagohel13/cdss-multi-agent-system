import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  connect,
  createWorkflowSkeleton,
  makeCode,
  makeExecuteTrigger,
  makeStickyNote,
} from '../lib/n8n-builders.mjs';

export function buildWf09ReportAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.reportAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Report Agent Overview',
      content:
        '### WF_09 Report Agent\nCombines all agent envelopes into a traceable JSON report + printable HTML summary, separating facts, analysis, evidence, draft suggestions, uncertainty, missing info, and component status.',
      position: [40, 40],
      width: 600,
      height: 140,
      color: 4,
    })
  );

  addNode(
    wf,
    makeExecuteTrigger({
      inputs: [
        { name: 'workflow_id', type: 'string' },
        { name: 'case_id', type: 'string' },
        { name: 'patient_id', type: 'string' },
        { name: 'document_envelope', type: 'object' },
        { name: 'patient_context_envelope', type: 'object' },
        { name: 'analysis_envelope', type: 'object' },
        { name: 'research_envelope', type: 'object' },
        { name: 'guidelines_envelope', type: 'object' },
        { name: 'evidence_envelope', type: 'object' },
        { name: 'recommendation_envelope', type: 'object' },
      ],
      position: [80, 260],
    })
  );

  const reportCode = `
const input = $input.first().json || {};
const workflowId = input.workflow_id || 'WF-UNKNOWN';
const caseId = input.case_id || 'CASE-UNKNOWN';
const patientId = input.patient_id || 'PATIENT-UNKNOWN';
const now = new Date().toISOString();

const docEnv = input.document_envelope || {};
const ctxEnv = input.patient_context_envelope || {};
const anaEnv = input.analysis_envelope || {};
const resEnv = input.research_envelope || {};
const guiEnv = input.guidelines_envelope || {};
const eviEnv = input.evidence_envelope || {};
const recEnv = input.recommendation_envelope || {};

const componentStatus = {
  orchestrator: 'success',
  document_agent: docEnv.status || 'unknown',
  patient_context: ctxEnv.status || 'unknown',
  clinical_analysis: anaEnv.status || 'unknown',
  medical_research: resEnv.status || 'unknown',
  guidelines: guiEnv.status || 'unknown',
  evidence_verification: eviEnv.status || 'unknown',
  recommendation: recEnv.status || 'unknown',
  report_agent: 'success',
};

const hasIncompleteComponents = Object.values(componentStatus).some(
  (status) =>
    ['failed', 'blocked', 'needs_review', 'partial', 'unknown'].includes(status)
);

const overallStatus =
  docEnv.status === 'blocked'
    ? 'blocked'
    : hasIncompleteComponents
      ? 'partial'
      : 'success';
const allSources = [
  ...(resEnv.data?.candidate_studies || []).map((s) => ({
    source_id: s.source_id,
    type: 'medical_literature',
    title: s.title,
    date: s.publication_date,
    url: s.url,
    access_status: s.access_status,
  })),
  ...(guiEnv.data?.guideline_candidates || []).map((g) => ({
    source_id: g.source_id,
    type: 'clinical_guideline',
    organization: g.issuing_organization,
    title: g.title,
    version: g.version,
    date: g.publication_date,
    url: g.url,
    access_status: g.access_status,
  })),
];

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const reportData = {
  report_version: '1.0.0',
  disclaimer: 'AI-ASSISTED CLINICAL DECISION SUPPORT PROTOTYPE. Mandatory qualified clinician review required. Must not be used to independently diagnose, prescribe, or authorize treatment.',
  pseudonymous_patient_id: patientId,
  case_id: caseId,
  workflow_id: workflowId,
  generated_at: now,
  doctor_review_status: 'pending_clinician_review',
  extracted_facts: docEnv.data || {},
  patient_context: ctxEnv.data || {},
  clinical_analysis: anaEnv.data || {},
  evidence_verification: eviEnv.data || {},
  draft_suggestions: recEnv.data || {},
    recommendation_status: recEnv.status || 'unknown',
  recommendation_safety_notice:
    recEnv.data?.safety_notice ||
    (recEnv.status === 'blocked'
      ? 'Recommendations were blocked because sufficient verified evidence was unavailable. Clinician assessment is required.'
      : 'All recommendations require independent clinician review.'),
  uncertainty_and_missing_info: {
    document_gaps: docEnv.data?.structured_document?.uncertainty_or_ocr_gaps || [],
    missing_history_categories: ctxEnv.data?.missing_categories || [],
    history_conflicts: ctxEnv.data?.conflicts_detected || [],
    analysis_missing_info: anaEnv.data?.missing_information || [],
    evidence_warnings: eviEnv.data?.upstream_source_warnings || [],
    recommendation_missing_impact: recEnv.data?.missing_information_impact || [],
  },
  source_list: allSources,
  component_status: componentStatus,
  component_errors: [
    ...(docEnv.errors || []),
    ...(ctxEnv.errors || []),
    ...(anaEnv.errors || []),
    ...(resEnv.errors || []),
    ...(guiEnv.errors || []),
    ...(eviEnv.errors || []),
    ...(recEnv.errors || []),
  ],
};
const statusRows = Object.entries(componentStatus)
  .map(([k, v]) => '<tr><td>' + esc(k) + '</td><td><strong>' + esc(v) + '</strong></td></tr>')
  .join('');

const findingsList = (docEnv.data?.structured_document?.extracted_findings || [])
  .map((f) => '<li>' + esc(f) + '</li>')
  .join('') || '<li>None extracted</li>';

const claimsHtml = (eviEnv.data?.claim_verifications || [])
  .map((c) => '<li><strong>[' + esc(c.verification_status) + ']</strong> ' + esc(c.claim) + ' <em>(' + esc(c.source_id) + ')</em><br/><small>' + esc(c.caveat) + '</small></li>')
  .join('') || '<li>No verified claims recorded</li>';

const optionsHtml = (recEnv.data?.clinician_options || [])
  .map((o) => '<li><strong>' + esc(o.option_title) + '</strong>: ' + esc(o.rationale) + '<br/><small>Sources: ' + esc((o.supporting_source_ids || []).join(', ')) + ' | Uncertainty: ' + esc(o.uncertainty_and_contraindications) + '</small></li>')
  .join('') || '<li>No draft options generated</li>';

reportData.report_html = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>CDSS Case Report ' + esc(caseId) + '</title>',
  '<style>body{font-family:Arial,sans-serif;max-width:900px;margin:24px auto;line-height:1.5;color:#1f2937} .banner{background:#fef3c7;border:1px solid #f59e0b;padding:12px;border-radius:6px;margin-bottom:16px} table{width:100%;border-collapse:collapse;margin:12px 0} td,th{border:1px solid #d1d5db;padding:6px 10px;text-align:left} h2{border-bottom:1px solid #e5e7eb;padding-bottom:4px}</style>',
  '</head><body>',
  '<h1>CDSS Case Support Report (Draft)</h1>',
  '<div class="banner"><strong>Mandatory Review Notice:</strong> ' + esc(reportData.disclaimer) + '</div>',
  '<p><strong>Case ID:</strong> ' + esc(caseId) + ' | <strong>Pseudonymous Patient ID:</strong> ' + esc(patientId) + ' | <strong>Workflow ID:</strong> ' + esc(workflowId) + ' | <strong>Review Status:</strong> ' + esc(reportData.doctor_review_status) + '</p>',
  '<h2>1. Extracted Clinical Facts</h2><ul>' + findingsList + '</ul>',
  '<h2>2. Patient Context</h2><p>' + esc(ctxEnv.data?.message || ('Record status: ' + (ctxEnv.data?.record_status || 'unknown'))) + '</p>',
  '<h2>3. Clinical Analysis (Not a Diagnosis)</h2><p>' + esc(anaEnv.data?.case_summary || 'Unavailable') + '</p>',
  '<h2>4. Evidence Verification</h2><ul>' + claimsHtml + '</ul>',
  '<h2>5. Draft Options for Clinician Consideration</h2>',
  '<p><strong>Recommendation Status:</strong> ' + esc(reportData.recommendation_status) + '</p>',
  '<p><strong>Safety Notice:</strong> ' + esc(reportData.recommendation_safety_notice) + '</p>',
  '<ul>' + optionsHtml + '</ul>',
  '<h2>6. Component Execution Status</h2><table><tr><th>Component</th><th>Status</th></tr>' + statusRows + '</table>',
  '</body></html>',
].join('\\n');

return [{
  json: {
    workflow_id: workflowId,
    case_id: caseId,
    patient_id: patientId,
    agent_name: 'report',
    status: overallStatus,
    data: reportData,
    errors: reportData.component_errors,
    metadata: {
      created_at: now,
      source_references: allSources.map((s) => s.source_id),
    },
  },
}];
  `.trim();
  addNode(
    wf,
    makeCode({
      name: 'Assemble Traceable Clinical Report',
      jsCode: reportCode,
      position: [380, 260],
      notes: 'Builds structured traceable JSON and printable HTML summary per CDSS Guide Section 5.9 & 14.',
    })
  );
  connect(wf, 'When Executed by Another Workflow', 'Assemble Traceable Clinical Report');
  return wf;
}