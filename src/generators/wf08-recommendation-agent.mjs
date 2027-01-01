import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  addGeminiStructuredAgent,
  connect,
  createWorkflowSkeleton,
  makeExecuteTrigger,
  makeSet,
  makeStickyNote,
} from '../lib/n8n-builders.mjs';

export function buildWf08RecommendationAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.recommendationAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Recommendation Agent Overview',
      content:
        '### WF_08 Recommendation Agent\nDrafts cautious, evidence-linked options for clinician consideration using verified/qualified evidence only. Never issues a diagnosis, prescription, or order.',
      position: [40, 20],
      width: 560,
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
        { name: 'clinical_analysis', type: 'object' },
        { name: 'evidence_result', type: 'object' },
        { name: 'patient_context', type: 'object' },
      ],
      position: [80, 260],
    })
  );

  const recSchema = {
    type: 'object',
    properties: {
      clinician_options: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            option_title: { type: 'string' },
            rationale: { type: 'string' },
            supporting_source_ids: { type: 'array', items: { type: 'string' } },
            evidence_strength: { type: 'string' },
            uncertainty_and_contraindications: { type: 'string' },
          },
          required: [
            'option_title',
            'rationale',
            'supporting_source_ids',
            'evidence_strength',
            'uncertainty_and_contraindications',
          ],
        },
      },
      clarifying_questions_for_doctor: { type: 'array', items: { type: 'string' } },
      missing_information_impact: { type: 'array', items: { type: 'string' } },
      safety_notice: { type: 'string' },
    },
    required: [
      'clinician_options',
      'clarifying_questions_for_doctor',
      'missing_information_impact',
      'safety_notice',
    ],
  };

  const { agentName } = addGeminiStructuredAgent(wf, {
    agentName: 'Recommendation Drafting Agent',
    promptExpr:
      '={{ "Draft cautious, evidence-linked clinician review options using ONLY verified/qualified evidence below.\\n\\nClinical Analysis:\\n" + JSON.stringify($json.clinical_analysis) + "\\n\\nEvidence Verification Gate Result:\\n" + JSON.stringify($json.evidence_result) + "\\n\\nPatient Context:\\n" + JSON.stringify($json.patient_context) }}',
    systemMessage:
      'You are the Recommendation Agent in a Clinical Decision Support System assisting a qualified doctor. STRICT RULES: (1) Present cautious, evidence-linked options and clarifying questions for the doctor â€” NEVER commands. (2) Rely ONLY on items verified as "Supported" or "Partially supported" (explicitly noting qualification), and surface "Conflicting" or "Not verified" gaps transparently. NEVER treat "Unsupported" items as evidence-based. (3) NEVER issue a diagnosis, NEVER prescribe medication, NEVER authorize treatment or clinical orders. (4) Always explain uncertainty, contraindications, and missing information. Output raw JSON only matching the schema.',
    outputSchema: recSchema,
    model: cfg.gemini.defaultModel,
    fixerModel: cfg.gemini.fixerModel,
    credentialId: cfg.gemini.credentialId,
    credentialName: cfg.gemini.credentialName,
    temperature: 0.1,
    position: [440, 220],
  });

  addNode(
    wf,
    makeSet({
      name: 'Return Recommendation Envelope',
      position: [820, 140],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('When Executed by Another Workflow').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('When Executed by Another Workflow').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('When Executed by Another Workflow').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'recommendation', type: 'string' },
        { name: 'status', value: 'success', type: 'string' },
        { name: 'data', value: '={{ $json.output }}', type: 'object' },
        { name: 'errors', value: '={{ [] }}', type: 'array' },
        {
          name: 'metadata',
          value:
            "={{ ({ created_at: $now.toISO(), source_references: $('When Executed by Another Workflow').first().json.evidence_result?.metadata?.source_references || [] }) }}",
          type: 'object',
        },
      ],
    })
  );

  addNode(
    wf,
    makeSet({
      name: 'Return Recommendation Failed Envelope',
      position: [820, 340],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('When Executed by Another Workflow').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('When Executed by Another Workflow').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('When Executed by Another Workflow').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'recommendation', type: 'string' },
        { name: 'status', value: 'failed', type: 'string' },
        {
          name: 'data',
          value: '={{ ({ clinician_options: [], clarifying_questions_for_doctor: [], missing_information_impact: ["Recommendation drafting failed"], safety_notice: "Manual clinician assessment required." }) }}',
          type: 'object',
        },
        {
          name: 'errors',
          value: '={{ ([{ code: "recommendation_llm_error", message: $json.error?.message || $json.error?.description || $json.message || ($json.error ? JSON.stringify($json.error) : "OpenAI recommendation call failed") }]) }}',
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

  connect(wf, 'When Executed by Another Workflow', agentName);
  connect(wf, agentName, 'Return Recommendation Envelope', { fromIndex: 0 });
  connect(wf, agentName, 'Return Recommendation Failed Envelope', { fromIndex: 1 });

  return wf;
}

