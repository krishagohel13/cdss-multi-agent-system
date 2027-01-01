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

export function buildWf04ClinicalAnalysisAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.clinicalAnalysisAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Clinical Analysis Overview',
      content:
        '### WF_04 Clinical Analysis Agent\nOrganizes current findings + prior timeline into structured clinical analysis. Explicitly labeled as analysis, NOT a confirmed diagnosis.',
      position: [40, 20],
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
        { name: 'document_result', type: 'object' },
        { name: 'patient_context', type: 'object' },
      ],
      position: [80, 260],
    })
  );

  const analysisSchema = {
    type: 'object',
    properties: {
      classification_label: { type: 'string' },
      case_summary: { type: 'string' },
      clinically_relevant_findings: { type: 'array', items: { type: 'string' } },
      possible_relationships: { type: 'array', items: { type: 'string' } },
      inconsistencies_and_conflicts: { type: 'array', items: { type: 'string' } },
      missing_information: { type: 'array', items: { type: 'string' } },
      questions_for_clinician: { type: 'array', items: { type: 'string' } },
      uncertainty_notes: { type: 'array', items: { type: 'string' } },
    },
    required: [
      'classification_label',
      'case_summary',
      'clinically_relevant_findings',
      'possible_relationships',
      'inconsistencies_and_conflicts',
      'missing_information',
      'questions_for_clinician',
      'uncertainty_notes',
    ],
  };

  const { agentName } = addGeminiStructuredAgent(wf, {
    agentName: 'Clinical Analysis Agent',
    promptExpr:
      '={{ "Analyze this pseudonymized clinical case.\\n\\nCurrent Document Result:\\n" + JSON.stringify($json.document_result) + "\\n\\nPrior Patient Context:\\n" + JSON.stringify($json.patient_context) }}',
    systemMessage:
      'You are the Clinical Analysis Agent in a Clinical Decision Support System assisting a qualified doctor. Organize the current clinical findings alongside prior patient history. Identify clinically relevant findings, possible relationships, inconsistencies, missing information, and questions for the clinician. STRICT BOUNDARIES: (1) Set classification_label to "analysis_not_confirmed_diagnosis". (2) NEVER claim a confirmed diagnosis. (3) NEVER prescribe medication or authorize treatment. (4) NEVER treat missing records as absence of medical history. (5) Output raw JSON only matching the schema.',
    outputSchema: analysisSchema,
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
      name: 'Return Analysis Envelope',
      position: [820, 140],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('When Executed by Another Workflow').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('When Executed by Another Workflow').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('When Executed by Another Workflow').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'clinical_analysis', type: 'string' },
        { name: 'status', value: 'success', type: 'string' },
        { name: 'data', value: '={{ $json.output }}', type: 'object' },
        { name: 'errors', value: '={{ [] }}', type: 'array' },
        {
          name: 'metadata',
          value:
            "={{ ({ created_at: $now.toISO(), source_references: [...($('When Executed by Another Workflow').first().json.document_result?.metadata?.source_references || []), ...($('When Executed by Another Workflow').first().json.patient_context?.metadata?.source_references || [])] }) }}",
          type: 'object',
        },
      ],
    })
  );

  addNode(
    wf,
    makeSet({
      name: 'Return Analysis Failed Envelope',
      position: [820, 340],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('When Executed by Another Workflow').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('When Executed by Another Workflow').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('When Executed by Another Workflow').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'clinical_analysis', type: 'string' },
        { name: 'status', value: 'failed', type: 'string' },
        {
          name: 'data',
          value: '={{ ({ classification_label: "analysis_not_confirmed_diagnosis", unavailable_reason: "LLM clinical analysis failed" }) }}',
          type: 'object',
        },
        {
          name: 'errors',
          value: '={{ ([{ code: "clinical_analysis_llm_error", message: $json.error?.message || $json.error?.description || $json.message || ($json.error ? JSON.stringify($json.error) : "OpenAI analysis call failed") }]) }}',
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
  connect(wf, agentName, 'Return Analysis Envelope', { fromIndex: 0 });
  connect(wf, agentName, 'Return Analysis Failed Envelope', { fromIndex: 1 });

  return wf;
}

