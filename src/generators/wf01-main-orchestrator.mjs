import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  connect,
  createWorkflowSkeleton,
  makeExecuteWorkflow,
  makeIfBoolean,
  makeRespond,
  makeSet,
  makeStickyNote,
  makeWebhook,
} from '../lib/n8n-builders.mjs';

function addStageNormalizer(wf, { resultNodeName, agentName, position }) {
  return addNode(
    wf,
    makeSet({
      name: resultNodeName,
      position,
      includeOtherFields: false,
      assignments: [
        {
          name: 'workflow_id',
          value: "={{ $json.workflow_id || $('Enrich Request Metadata').first().json.workflow_id }}",
          type: 'string',
        },
        {
          name: 'case_id',
          value: "={{ $json.case_id || $('Enrich Request Metadata').first().json.body.case_id }}",
          type: 'string',
        },
        {
          name: 'patient_id',
          value: "={{ $json.patient_id || $('Enrich Request Metadata').first().json.body.patient_id }}",
          type: 'string',
        },
        {
          name: 'agent_name',
          value: `={{ $json.agent_name || '${agentName}' }}`,
          type: 'string',
        },
        {
          name: 'status',
          value: "={{ $json.agent_name ? $json.status : 'failed' }}",
          type: 'string',
        },
        {
          name: 'data',
          value: '={{ $json.agent_name ? ($json.data || {}) : ({}) }}',
          type: 'object',
        },
        {
          name: 'errors',
          value:
            "={{ $json.agent_name ? ($json.errors || []) : ([{ code: 'subworkflow_error', message: $json.error?.message || $json.message || 'Sub-workflow execution failed' }]) }}",
          type: 'array',
        },
        {
          name: 'metadata',
          value:
            '={{ $json.agent_name ? ($json.metadata || { created_at: $now.toISO(), source_references: [] }) : ({ created_at: $now.toISO(), source_references: [] }) }}',
          type: 'object',
        },
      ],
    })
  );
}

export function buildWf01MainOrchestrator(cfg = CDSS_CONFIG, workflowIds = {}) {
  const wf = createWorkflowSkeleton(cfg.workflows.orchestrator);

  const idFor = (wfName) => workflowIds[wfName] || `REPLACE_WITH_${wfName.toUpperCase()}_ID`;

  addNode(
    wf,
    makeStickyNote({
      name: 'Orchestrator Overview',
      content:
        '### WF_01 Main Orchestrator (CDSS Multi-Agent Pipeline)\nIntake -> Schema Validation (400 on invalid) -> Document & Privacy Gate (422 if blocked) -> Patient Context -> Clinical Analysis -> PubMed Research + Guidelines -> Evidence Gate -> Recommendations -> Traceable Report.',
      position: [40, 20],
      width: 900,
      height: 140,
      color: 5,
    })
  );

  // Stage 1: Request intake + metadata enrichment + schema validation
  addNode(
    wf,
    makeWebhook({
      name: 'Webhook',
      path: cfg.webhooks.orchestratorPath,
      method: 'POST',
      responseMode: 'responseNode',
      position: [60, 280],
    })
  );

  addNode(
    wf,
    makeSet({
      name: 'Enrich Request Metadata',
      position: [300, 280],
      includeOtherFields: true,
      assignments: [
        { name: 'workflow_id', value: '={{ "WF-" + $execution.id }}', type: 'string' },
        {
          name: 'request_type',
          value: '={{ $json.body?.request_type || "clinical_analysis" }}',
          type: 'string',
        },
        { name: 'processing_status', value: 'request_received', type: 'string' },
        { name: 'system_name', value: cfg.systemName, type: 'string' },
        { name: 'received_at', value: '={{ $now.toISO() }}', type: 'string' },
      ],
    })
  );

  const requestValidationExpr = `={{ (() => {
  const body = $json.body || {};
  const errors = [];
  const REQUIRED_SCHEMA = {
    type: "object",
    required: ["patient_id", "case_id", "request_type"],
    properties: {
      patient_id: { type: "string", minLength: 1 },
      case_id: { type: "string", minLength: 1 },
      request_type: { type: "string", minLength: 1 },
      patient: { type: "object" },
      clinical_document: { type: "object" },
      jurisdiction: { type: "string" },
      rag_reference_evidence: { type: "array" }
    }
  };
  for (const field of ["patient_id", "case_id", "request_type"]) {
    if (!body[field] || typeof body[field] !== "string" || !body[field].trim()) {
      errors.push({ p: field, m: "Missing or empty required string field: " + field });
    }
  }
  if (body.patient !== undefined && (typeof body.patient !== "object" || body.patient === null || Array.isArray(body.patient))) {
    errors.push({ p: "patient", m: "Expected object for patient" });
  }
  if (body.clinical_document !== undefined && (typeof body.clinical_document !== "object" || body.clinical_document === null || Array.isArray(body.clinical_document))) {
    errors.push({ p: "clinical_document", m: "Expected object for clinical_document" });
  }
  if (body.rag_reference_evidence !== undefined && !Array.isArray(body.rag_reference_evidence)) {
    errors.push({ p: "rag_reference_evidence", m: "Expected array for rag_reference_evidence" });
  }
  if (errors.length === 0) return { valid: true, validationError: null };
  const details = {};
  for (const e of errors) details[e.p] = e.m;
  return {
    valid: false,
    validationError: "Validation failed (" + errors.length + " issue" + (errors.length > 1 ? "s" : "") + ")",
    details,
    requiredSchema: REQUIRED_SCHEMA
  };
})() }}`;

  addNode(
    wf,
    makeSet({
      name: 'Validate Request Schema',
      position: [540, 280],
      includeOtherFields: true,
      assignments: [{ name: 'validation_result', value: requestValidationExpr, type: 'object' }],
    })
  );

  addNode(
    wf,
    makeIfBoolean({
      name: 'If Request Valid',
      leftValue: '={{ $json.validation_result.valid }}',
      position: [780, 280],
    })
  );

  addNode(
    wf,
    makeRespond({
      name: 'Respond 400 Invalid Request',
      responseCode: 400,
      responseBody:
        '={{ ({\n  status: "error",\n  error: "validation_error",\n  workflow_id: $json.workflow_id,\n  processing_status: "invalid_request",\n  message: $json.validation_result.validationError,\n  details: $json.validation_result.details,\n  request_schema: $json.validation_result.requiredSchema\n}) }}',
      position: [1040, 520],
    })
  );

  // Stage 2: Document Agent + Privacy Gate
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_02 Document Agent',
      targetWorkflowName: cfg.workflows.documentAgent,
      placeholderId: idFor(cfg.workflows.documentAgent),
      position: [1040, 240],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        clinical_document: { type: 'object', value: "={{ $('Enrich Request Metadata').first().json.body.clinical_document || {} }}" },
        patient: { type: 'object', value: "={{ $('Enrich Request Metadata').first().json.body.patient || {} }}" },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Document Result',
    agentName: 'document_agent',
    position: [1280, 240],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Document Agent Succeeded',
      leftValue: "={{ ['success', 'partial', 'blocked'].includes($json.status) }}",
      position: [1400, 240],
    })
  );
  addNode(
    wf,
    makeIfBoolean({
      name: 'If Privacy Gate Passed',
      leftValue: "={{ $json.status !== 'blocked' && $json.status !== 'failed' }}",
      position: [1520, 240],
    })
  );

  addNode(
    wf,
    makeRespond({
      name: 'Respond 422 Privacy Gate Blocked',
      responseCode: 422,
      responseBody:
        '={{ ({\n  status: "blocked",\n  workflow_id: $json.workflow_id,\n  case_id: $json.case_id,\n  patient_id: $json.patient_id,\n  processing_status: "blocked_by_privacy_gate",\n  doctor_review_status: "secure_review_required",\n  document_agent: $json\n}) }}',
      position: [1780, 520],
    })
  );

  // Stage 3: Patient Context Agent
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_03 Patient Context Agent',
      targetWorkflowName: cfg.workflows.patientContextAgent,
      placeholderId: idFor(cfg.workflows.patientContextAgent),
      position: [1780, 200],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        request_type: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.request_type }}" },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Patient Context Result',
    agentName: 'patient_context',
    position: [2020, 200],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Patient Context Succeeded',
      leftValue: "={{ ['success', 'partial'].includes($json.status) }}",
      position: [2140, 200],
    })
  );
  // Stage 4: Clinical Analysis Agent
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_04 Clinical Analysis Agent',
      targetWorkflowName: cfg.workflows.clinicalAnalysisAgent,
      placeholderId: idFor(cfg.workflows.clinicalAnalysisAgent),
      position: [2260, 200],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        document_result: { type: 'object', value: "={{ $('Document Result').first().json }}" },
        patient_context: { type: 'object', value: "={{ $('Patient Context Result').first().json }}" },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Clinical Analysis Result',
    agentName: 'clinical_analysis',
    position: [2500, 200],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Clinical Analysis Succeeded',
      leftValue: "={{ ['success', 'partial'].includes($json.status) }}",
      position: [2620, 200],
    })
  );

  // Stage 5A: Medical Research Agent (PubMed)
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_05 Medical Research Agent',
      targetWorkflowName: cfg.workflows.medicalResearchAgent,
      placeholderId: idFor(cfg.workflows.medicalResearchAgent),
      position: [2740, 200],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        clinical_query: {
          type: 'string',
          value:
            "={{ ($('Document Result').first().json.data?.structured_document?.clinical_search_terms || []).join(' ') || $('Enrich Request Metadata').first().json.body.clinical_document?.finding || 'clinical case review' }}",
        },
        age_band: {
          type: 'string',
          value: "={{ $('Document Result').first().json.data?.pseudonymized_patient?.age_band || 'unspecified' }}",
        },
        sex: {
          type: 'string',
          value: "={{ $('Document Result').first().json.data?.pseudonymized_patient?.sex || 'unspecified' }}",
        },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Medical Research Result',
    agentName: 'medical_research',
    position: [2980, 200],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Medical Research Succeeded',
      leftValue: "={{ ['success', 'partial'].includes($json.status) }}",
      position: [3100, 200],
    })
  );
  // Stage 5B: Guidelines Agent
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_06 Guidelines Agent',
      targetWorkflowName: cfg.workflows.guidelinesAgent,
      placeholderId: idFor(cfg.workflows.guidelinesAgent),
      position: [3220, 200],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        clinical_topic: {
          type: 'string',
          value:
            "={{ ($('Document Result').first().json.data?.structured_document?.extracted_findings || []).join(' ') || $('Enrich Request Metadata').first().json.body.clinical_document?.finding || '' }}",
        },
        jurisdiction: {
          type: 'string',
          value: "={{ $('Enrich Request Metadata').first().json.body.jurisdiction || 'India' }}",
        },
        population: {
          type: 'string',
          value:
            "={{ ($('Document Result').first().json.data?.pseudonymized_patient?.age_band || 'Adult') + ' ' + ($('Document Result').first().json.data?.pseudonymized_patient?.sex || '') }}",
        },
        rag_reference_evidence: {
          type: 'array',
          value: "={{ $('Enrich Request Metadata').first().json.body.rag_reference_evidence || [] }}",
        },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Guidelines Result',
    agentName: 'guidelines',
    position: [3460, 200],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Guidelines Succeeded',
      leftValue: "={{ ['success', 'partial'].includes($json.status) }}",
      position: [3580, 200],
    })
  );
  // Stage 6: Evidence Verification Gate
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_07 Evidence Agent',
      targetWorkflowName: cfg.workflows.evidenceAgent,
      placeholderId: idFor(cfg.workflows.evidenceAgent),
      position: [3700, 200],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        clinical_analysis: { type: 'object', value: "={{ $('Clinical Analysis Result').first().json }}" },
        research_result: { type: 'object', value: "={{ $('Medical Research Result').first().json }}" },
        guidelines_result: { type: 'object', value: "={{ $('Guidelines Result').first().json }}" },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Evidence Result',
    agentName: 'evidence_verification',
    position: [3940, 200],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Evidence Agent Succeeded',
      leftValue: "={{ ['success', 'partial'].includes($json.status) }}",
      position: [4060, 200],
    })
  );
  // Stage 6B: Deterministic Evidence Sufficiency Gate
  addNode(
    wf,
    makeIfBoolean({
      name: 'If Evidence Sufficient',
      leftValue: `={{ 
  ['success', 'partial'].includes($json.status) &&
  Array.isArray($json.data?.claim_verifications) &&
  $json.data.claim_verifications.some(
    (claim) =>
      claim.provenance_verified === true &&
      typeof claim.source_id === 'string' &&
      claim.source_id.trim() !== '' &&
      claim.source_id !== 'NONE' &&
      claim.verification_status === 'Supported'
  )
}}`,
      position: [4180, 200],
    })
  );
    // Stage 6C: Block Recommendations When Evidence Is Insufficient
  addNode(
    wf,
    makeSet({
      name: 'Return Recommendation Blocked Envelope',
      position: [3940, 520],
      includeOtherFields: false,
      assignments: [
        {
          name: 'workflow_id',
          value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}",
          type: 'string',
        },
        {
          name: 'case_id',
          value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}",
          type: 'string',
        },
        {
          name: 'patient_id',
          value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}",
          type: 'string',
        },
        {
          name: 'agent_name',
          value: 'recommendation',
          type: 'string',
        },
        {
          name: 'status',
          value: 'blocked',
          type: 'string',
        },
        {
          name: 'data',
          value: `={{ ({
            clinician_options: [],
            clarifying_questions: [],
            missing_information_impact: "Recommendation generation was blocked because no provenance-verified supported or partially supported evidence claim was available.",
            safety_notice: "No AI-generated recommendations were produced. Clinician assessment and independent review are required."
          }) }}`,
          type: 'object',
        },
        {
          name: 'errors',
          value: `={{ ([{
            code: 'evidence_gate_blocked',
            message: 'Insufficient verified evidence. Recommendation Agent was not executed.'
          }]) }}`,
          type: 'array',
        },
        {
          name: 'metadata',
          value: `={{ ({
            created_at: $now.toISO(),
            source_references: []
          }) }}`,
          type: 'object',
        },
      ],
    })
  );
  // Stage 7: Recommendation Agent
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_08 Recommendation Agent',
      targetWorkflowName: cfg.workflows.recommendationAgent,
      placeholderId: idFor(cfg.workflows.recommendationAgent),
      position: [4180, 200],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        clinical_analysis: { type: 'object', value: "={{ $('Clinical Analysis Result').first().json }}" },
        evidence_result: { type: 'object', value: "={{ $('Evidence Result').first().json }}" },
        patient_context: { type: 'object', value: "={{ $('Patient Context Result').first().json }}" },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Recommendation Result',
    agentName: 'recommendation',
    position: [4420, 200],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Recommendation Agent Succeeded',
      leftValue: "={{ ['success', 'partial', 'blocked'].includes($json.status) }}",
      position: [4540, 200],
    })
  );
  // Stage 8: Report Agent
  addNode(
    wf,
    makeExecuteWorkflow({
      name: 'Call WF_09 Report Agent',
      targetWorkflowName: cfg.workflows.reportAgent,
      placeholderId: idFor(cfg.workflows.reportAgent),
      position: [4660, 200],
      inputs: {
        workflow_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.workflow_id }}" },
        case_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.case_id }}" },
        patient_id: { type: 'string', value: "={{ $('Enrich Request Metadata').first().json.body.patient_id }}" },
        document_envelope: { type: 'object', value: "={{ $('Document Result').first().json }}" },
        patient_context_envelope: { type: 'object', value: "={{ $('Patient Context Result').first().json }}" },
        analysis_envelope: { type: 'object', value: "={{ $('Clinical Analysis Result').first().json }}" },
        research_envelope: { type: 'object', value: "={{ $('Medical Research Result').first().json }}" },
        guidelines_envelope: { type: 'object', value: "={{ $('Guidelines Result').first().json }}" },
        evidence_envelope: { type: 'object', value: "={{ $('Evidence Result').first().json }}" },
        recommendation_envelope: { type: 'object', value: "={{ $('Recommendation Result').first().json }}" },
      },
    })
  );
  addStageNormalizer(wf, {
    resultNodeName: 'Report Result',
    agentName: 'report',
    position: [4900, 200],
  });
    addNode(
    wf,
    makeIfBoolean({
      name: 'If Report Succeeded',
      leftValue: "={{ ['success', 'partial'].includes($json.status) }}",
      position: [5020, 200],
    })
  );
  addNode(
    wf,
    makeRespond({
      name: 'Respond 200 Traceable Draft Report',
      responseCode: 200,
      responseBody: '={{ $json }}',
      position: [5140, 200],
    })
  );
    // Shared failure response for required agent failures.
  addNode(
    wf,
    makeRespond({
      name: 'Respond 502 Agent Execution Failed',
      responseCode: 502,
      responseBody:
        '={{ ({\n  status: "error",\n  error: "agent_execution_failed",\n  workflow_id: $json.workflow_id,\n  case_id: $json.case_id,\n  processing_status: "agent_execution_failed",\n  failed_stage: $json.agent_name || "unknown",\n  doctor_review_status: "clinician_review_required",\n  message: "A required processing stage could not be completed. No successful clinical report is available."\n}) }}',
      position: [5140, 650],
    })
  );

  // Connect Stage 1
  connect(wf, 'Webhook', 'Enrich Request Metadata');
  connect(wf, 'Enrich Request Metadata', 'Validate Request Schema');
  connect(wf, 'Validate Request Schema', 'If Request Valid');
  connect(wf, 'If Request Valid', 'Call WF_02 Document Agent', { fromIndex: 0 });
  connect(wf, 'If Request Valid', 'Respond 400 Invalid Request', { fromIndex: 1 });

    // Connect Stage 2 + Document Agent Failure Handling + Privacy Gate
  connect(wf, 'Call WF_02 Document Agent', 'Document Result', { fromIndex: 0 });
  connect(wf, 'Call WF_02 Document Agent', 'Document Result', { fromIndex: 1 });

  connect(wf, 'Document Result', 'If Document Agent Succeeded');

  connect(wf, 'If Document Agent Succeeded', 'If Privacy Gate Passed', {
    fromIndex: 0,
  });

  connect(wf, 'If Document Agent Succeeded', 'Respond 502 Agent Execution Failed', {
    fromIndex: 1,
  });

  connect(wf, 'If Privacy Gate Passed', 'Call WF_03 Patient Context Agent', {
    fromIndex: 0,
  });

  connect(wf, 'If Privacy Gate Passed', 'Respond 422 Privacy Gate Blocked', {
    fromIndex: 1,
  });

  // Connect Stages 3 -> 9
  const chain = [
    ['Call WF_03 Patient Context Agent', 'Patient Context Result'],
    ['Call WF_04 Clinical Analysis Agent', 'Clinical Analysis Result'],
    ['Call WF_05 Medical Research Agent', 'Medical Research Result'],
    ['Call WF_06 Guidelines Agent', 'Guidelines Result'],
    ['Call WF_07 Evidence Agent', 'Evidence Result'],
    ['Call WF_08 Recommendation Agent', 'Recommendation Result'],
    ['Call WF_09 Report Agent', 'Report Result'],
  ];
    for (let i = 0; i < chain.length; i++) {
    const [callNode, resNode] = chain[i];

    connect(wf, callNode, resNode, { fromIndex: 0 });
    connect(wf, callNode, resNode, { fromIndex: 1 });

    if (i === 4) {
      // Evidence Result is routed through the Evidence Sufficiency Gate.
      continue;
    }

    if (i < chain.length - 1) {
        if (i === 0) {
        connect(wf, resNode, 'If Patient Context Succeeded');
        connect(wf, 'If Patient Context Succeeded', chain[i + 1][0], {
          fromIndex: 0,
        });
        connect(wf, 'If Patient Context Succeeded', 'Respond 502 Agent Execution Failed', {
          fromIndex: 1,
        });
            } else if (i === 1) {
        connect(wf, resNode, 'If Clinical Analysis Succeeded');
        connect(wf, 'If Clinical Analysis Succeeded', chain[i + 1][0], {
          fromIndex: 0,
        });
        connect(wf, 'If Clinical Analysis Succeeded', 'Respond 502 Agent Execution Failed', {
          fromIndex: 1,
        });
            } else if (i === 2) {
        connect(wf, resNode, 'If Medical Research Succeeded');
        connect(wf, 'If Medical Research Succeeded', chain[i + 1][0], {
          fromIndex: 0,
        });
        connect(wf, 'If Medical Research Succeeded', 'Respond 502 Agent Execution Failed', {
          fromIndex: 1,
        });
            } else if (i === 3) {
        connect(wf, resNode, 'If Guidelines Succeeded');
        connect(wf, 'If Guidelines Succeeded', chain[i + 1][0], {
          fromIndex: 0,
        });
        connect(wf, 'If Guidelines Succeeded', 'Respond 502 Agent Execution Failed', {
          fromIndex: 1,
        });
            } else if (i === 5) {
        // Recommendation may be blocked intentionally; only technical failure stops processing.
        connect(wf, resNode, 'If Recommendation Agent Succeeded');

        connect(wf, 'If Recommendation Agent Succeeded', chain[i + 1][0], {
          fromIndex: 0,
        });

        connect(wf, 'If Recommendation Agent Succeeded', 'Respond 502 Agent Execution Failed', {
          fromIndex: 1,
        });
      } else {
        connect(wf, resNode, chain[i + 1][0]);
      }
        } else {
      // Final report must pass its status check before HTTP 200.
      connect(wf, resNode, 'If Report Succeeded');

      connect(wf, 'If Report Succeeded', 'Respond 200 Traceable Draft Report', {
        fromIndex: 0,
      });

      connect(wf, 'If Report Succeeded', 'Respond 502 Agent Execution Failed', {
        fromIndex: 1,
      });
    }
  }
    // Evidence Sufficiency Gate connections
    // Evidence Agent technical failure handling.
  connect(wf, 'Evidence Result', 'If Evidence Agent Succeeded');
  connect(wf, 'If Evidence Agent Succeeded', 'If Evidence Sufficient', {
    fromIndex: 0,
  });
  connect(wf, 'If Evidence Agent Succeeded', 'Respond 502 Agent Execution Failed', {
    fromIndex: 1,
  });
  // TRUE: sufficient verified evidence; execute Recommendation Agent.
  connect(wf, 'If Evidence Sufficient', 'Call WF_08 Recommendation Agent', {
    fromIndex: 0,
  });

  // FALSE: insufficient evidence; return blocked recommendation envelope.
  connect(wf, 'If Evidence Sufficient', 'Return Recommendation Blocked Envelope', {
    fromIndex: 1,
  });

    // Both paths converge before the Report Agent.
  connect(wf, 'Return Recommendation Blocked Envelope', 'Recommendation Result');
  return wf;
}
