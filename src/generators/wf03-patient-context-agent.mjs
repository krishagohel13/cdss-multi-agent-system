import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  connect,
  createWorkflowSkeleton,
  makeCode,
  makeExecuteTrigger,
  makeStickyNote,
} from '../lib/n8n-builders.mjs';

export function buildWf03PatientContextAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.patientContextAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Patient Context Overview',
      content:
        '### WF_03 Patient Context Agent (Synthetic Store)\nRetrieves prior clinical timeline using pseudonymous patient_id only. Swap the Code lookup node for a PostgreSQL query node when the governed DB is provisioned.',
      position: [40, 40],
      width: 520,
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
        { name: 'request_type', type: 'string' },
      ],
      position: [80, 260],
    })
  );

  const lookupJs = `
const input = $input.first().json || {};
const workflowId = input.workflow_id || 'WF-UNKNOWN';
const caseId = input.case_id || 'CASE-UNKNOWN';
const patientId = String(input.patient_id || '').trim();

// Synthetic prototype clinical data store (Section 6.4 & Section 7 of CDSS Project Guide)
const SYNTHETIC_RECORDS = {
  PATIENT_001: {
    record_status: 'records_found',
    timeline: [
      {
        date: '2025-11-12',
        category: 'encounter',
        summary: 'Outpatient primary care visit for persistent dry cough (3 weeks).',
        certainty: 'confirmed',
        source_ref: 'SYNTH_ENC_2025_11_12',
      },
      {
        date: '2025-11-14',
        category: 'imaging',
        summary: 'Prior chest X-ray noted mild right upper zone haziness; repeat imaging advised.',
        certainty: 'confirmed',
        source_ref: 'SYNTH_IMG_2025_11_14',
      },
      {
        date: '2026-02-03',
        category: 'medication_and_history',
        summary: 'Patient-reported 15 pack-year smoking history (quit 2022). No documented drug allergies.',
        certainty: 'patient_reported',
        source_ref: 'SYNTH_HX_2026_02_03',
      },
    ],
    prior_diagnoses: ['Chronic bronchitis (2023, provisional)'],
    medications: ['Amlodipine 5mg daily (confirmed)'],
    allergies: ['No documented medication allergies in synthetic record'],
    missing_categories: ['Recent spirometry / PFTs', 'Complete blood count / CRP'],
    conflicts_detected: [],
  },
  PATIENT_002: {
    record_status: 'records_found',
    timeline: [
      {
        date: '2026-01-10',
        category: 'condition',
        summary: 'Type 2 diabetes mellitus documented in endocrinology note.',
        certainty: 'confirmed',
        source_ref: 'SYNTH_ENC_2026_01_10',
      },
      {
        date: '2026-01-10',
        category: 'lab',
        summary: 'HbA1c 7.9% (conflicting duplicate entry lists 7.4% on 2026-01-12).',
        certainty: 'uncertain_conflict',
        source_ref: 'SYNTH_LAB_2026_01_10',
      },
    ],
    prior_diagnoses: ['Type 2 diabetes mellitus', 'Essential hypertension'],
    medications: ['Metformin 500mg BD'],
    allergies: ['Penicillin (patient-reported rash)'],
    missing_categories: ['eGFR / renal panel'],
    conflicts_detected: ['Conflicting HbA1c values between 2026-01-10 (7.9%) and 2026-01-12 (7.4%)'],
  },
  PATIENT_DUP: {
    record_status: 'ambiguous_match',
    ambiguous_candidates: 2,
  },
};

const now = new Date().toISOString();

if (!patientId) {
  return [{
    json: {
      workflow_id: workflowId,
      case_id: caseId,
      patient_id: 'MISSING',
      agent_name: 'patient_context',
      status: 'failed',
      data: { record_status: 'invalid_patient_id' },
      errors: [{ code: 'missing_patient_id', message: 'Pseudonymous patient_id is required.' }],
      metadata: { created_at: now, source_references: [] },
    },
  }];
}

const rec = SYNTHETIC_RECORDS[patientId];

if (!rec) {
  // Mandatory phrasing from CDSS Guide Section 3: never state "No medical history"
  return [{
    json: {
      workflow_id: workflowId,
      case_id: caseId,
      patient_id: patientId,
      agent_name: 'patient_context',
      status: 'success',
      data: {
        record_status: 'no_records_available',
        message: 'No previous records available in the connected data sources',
        timeline: [],
        prior_diagnoses: [],
        medications: [],
        allergies: [],
        missing_categories: ['All prior clinical history categories unavailable in connected data sources'],
        conflicts_detected: [],
      },
      errors: [],
      metadata: { created_at: now, source_references: ['synthetic_clinical_store'] },
    },
  }];
}

if (rec.record_status === 'ambiguous_match') {
  return [{
    json: {
      workflow_id: workflowId,
      case_id: caseId,
      patient_id: patientId,
      agent_name: 'patient_context',
      status: 'needs_review',
      data: {
        record_status: 'ambiguous_match',
        message: 'Ambiguous or duplicate pseudonymous match detected; sent for human reconciliation.',
        ambiguous_candidates: rec.ambiguous_candidates,
      },
      errors: [{ code: 'ambiguous_patient_match', message: 'Multiple potential patient matches; never silently merged.' }],
      metadata: { created_at: now, source_references: ['synthetic_clinical_store'] },
    },
  }];
}

const refs = rec.timeline.map((t) => t.source_ref);

return [{
  json: {
    workflow_id: workflowId,
    case_id: caseId,
    patient_id: patientId,
    agent_name: 'patient_context',
    status: 'success',
    data: rec,
    errors: [],
    metadata: {
      created_at: now,
      source_references: refs,
    },
  },
}];
`.trim();

  addNode(
    wf,
    makeCode({
      name: 'Query Pseudonymous Clinical Store',
      jsCode: lookupJs,
      position: [380, 260],
      notes: 'Synthetic prototype lookup. Replace or precede with PostgreSQL query node when production DB is connected.',
    })
  );

  connect(wf, 'When Executed by Another Workflow', 'Query Pseudonymous Clinical Store');

  return wf;
}
