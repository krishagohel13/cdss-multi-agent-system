import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  connect,
  createWorkflowSkeleton,
  makeIfBoolean,
  makeRespond,
  makeSet,
  makeStickyNote,
  makeWebhook,
} from '../lib/n8n-builders.mjs';

export function buildWf10ClinicianReviewGate(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.clinicianReviewGate);

  addNode(
    wf,
    makeStickyNote({
      name: 'Clinician Review Gate Overview',
      content:
        '### WF_10 Mandatory Human Doctor Review Gate\nStage 10 from CDSS Blueprint: authenticated clinician approves, edits, annotates, or rejects a draft report and records an audit trail.',
      position: [40, 20],
      width: 600,
      height: 140,
      color: 4,
    })
  );

  addNode(
    wf,
    makeWebhook({
      name: 'Clinician Review Webhook',
      path: cfg.webhooks.clinicianReviewPath,
      method: 'POST',
      responseMode: 'responseNode',
      position: [80, 280],
    })
  );

  const reviewValidationExpr = `={{ (() => {
  const body = $json.body || {};
  const errors = [];
  const REQUIRED_SCHEMA = {
    type: "object",
    required: ["workflow_id", "case_id", "patient_id", "reviewer_id", "decision"],
    properties: {
      workflow_id: { type: "string" },
      case_id: { type: "string" },
      patient_id: { type: "string" },
      reviewer_id: { type: "string" },
      decision: { type: "string", enum: ["approved", "approved_with_edits", "rejected", "needs_more_info"] },
      clinician_notes: { type: "string" },
      report_version: { type: "string" }
    }
  };
  for (const field of ["workflow_id", "case_id", "patient_id", "reviewer_id"]) {
    if (!body[field] || typeof body[field] !== "string" || !body[field].trim()) {
      errors.push({ p: field, m: "Missing or empty string for " + field });
    }
  }
  const allowed = ["approved", "approved_with_edits", "rejected", "needs_more_info"];
  if (!body.decision || allowed.indexOf(body.decision) === -1) {
    errors.push({ p: "decision", m: "Decision must be one of: " + allowed.join(", ") });
  }
  if (errors.length === 0) return { valid: true, validationError: null };
  const details = {};
  for (const e of errors) details[e.p] = e.m;
  return { valid: false, validationError: "Clinician review payload invalid", details, requiredSchema: REQUIRED_SCHEMA };
})() }}`;

  addNode(
    wf,
    makeSet({
      name: 'Validate Review Payload',
      position: [340, 280],
      includeOtherFields: true,
      assignments: [{ name: 'result', value: reviewValidationExpr, type: 'object' }],
    })
  );

  addNode(
    wf,
    makeIfBoolean({
      name: 'If Review Valid',
      leftValue: '={{ $json.result.valid }}',
      position: [600, 280],
    })
  );

  addNode(
    wf,
    makeSet({
      name: 'Build Clinician Audit Record',
      position: [880, 180],
      includeOtherFields: false,
      assignments: [
        { name: 'status', value: 'recorded', type: 'string' },
        { name: 'audit_id', value: '={{ "AUDIT-" + $execution.id }}', type: 'string' },
        { name: 'workflow_id', value: '={{ $json.body.workflow_id }}', type: 'string' },
        { name: 'case_id', value: '={{ $json.body.case_id }}', type: 'string' },
        { name: 'patient_id', value: '={{ $json.body.patient_id }}', type: 'string' },
        { name: 'reviewer_id', value: '={{ $json.body.reviewer_id }}', type: 'string' },
        { name: 'decision', value: '={{ $json.body.decision }}', type: 'string' },
        { name: 'report_version', value: '={{ $json.body.report_version || "1.0.0" }}', type: 'string' },
        { name: 'clinician_notes', value: '={{ $json.body.clinician_notes || "" }}', type: 'string' },
        { name: 'annotations', value: '={{ $json.body.annotations || [] }}', type: 'array' },
        { name: 'reviewed_at', value: '={{ $now.toISO() }}', type: 'string' },
        { name: 'human_approval_completed', value: '={{ $json.body.decision === "approved" || $json.body.decision === "approved_with_edits" }}', type: 'boolean' },
      ],
    })
  );

  addNode(
    wf,
    makeRespond({
      name: 'Respond 200 Review Recorded',
      responseCode: 200,
      responseBody: '={{ $json }}',
      position: [1160, 180],
    })
  );

  addNode(
    wf,
    makeRespond({
      name: 'Respond 400 Invalid Review',
      responseCode: 400,
      responseBody:
        '={{ ({\n  status: "error",\n  error: "validation_error",\n  message: $json.result.validationError,\n  details: $json.result.details,\n  request_schema: $json.result.requiredSchema\n}) }}',
      position: [880, 420],
    })
  );

  connect(wf, 'Clinician Review Webhook', 'Validate Review Payload');
  connect(wf, 'Validate Review Payload', 'If Review Valid');
  connect(wf, 'If Review Valid', 'Build Clinician Audit Record', { fromIndex: 0 });
  connect(wf, 'If Review Valid', 'Respond 400 Invalid Review', { fromIndex: 1 });
  connect(wf, 'Build Clinician Audit Record', 'Respond 200 Review Recorded');

  return wf;
}
