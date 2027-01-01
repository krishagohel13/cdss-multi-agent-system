import fs from 'node:fs';
import path from 'node:path';
import { CDSS_CONFIG } from '../config/cdss.config.mjs';
import { loadEnv } from './lib/env.mjs';
loadEnv();
const BASE_URL = (process.env.N8N_BASE_URL || 'http://localhost:5678').replace(/\/+$/, '');
const manifestPath = path.resolve(process.cwd(), 'deployment-manifest.json');
const manifest = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  : null;
const USE_TEST_WEBHOOK = process.argv.includes('--test-webhook');
const INTEGRATION_ONLY = process.argv.includes('--integration-only');
const ORCH_URL = USE_TEST_WEBHOOK
  ? (manifest?.webhooks?.orchestrator_test || `${BASE_URL}/webhook-test/${CDSS_CONFIG.webhooks.orchestratorPath}`)
  : (manifest?.webhooks?.orchestrator_production || `${BASE_URL}/webhook/${CDSS_CONFIG.webhooks.orchestratorPath}`);
const REVIEW_URL = USE_TEST_WEBHOOK
  ? (manifest?.webhooks?.clinician_review_test || `${BASE_URL}/webhook-test/${CDSS_CONFIG.webhooks.clinicianReviewPath}`)
  : (manifest?.webhooks?.clinician_review_production || `${BASE_URL}/webhook/${CDSS_CONFIG.webhooks.clinicianReviewPath}`);
async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(150000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}
function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}
async function runTests() {
  console.log(`\nRunning CDSS Synthetic Test Suite against:
  Orchestrator: ${ORCH_URL}
  Review Gate:  ${REVIEW_URL}
`);
  let passed = 0;
  let failed = 0;
  async function testCase(name, fn) {
    process.stdout.write(`  [RUN ] ${name}...`);
    const started = Date.now();
    try {
      await fn();
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`\r  [PASS] ${name} (${secs}s)`);
      passed++;
      return true;
    } catch (err) {
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      console.error(`\r  [FAIL] ${name} (${secs}s): ${err.message}`);
      failed++;
      return false;
    }
  }
  let capturedWorkflowId = null;
  // Required components for a complete clinical workflow.
  const REQUIRED_COMPONENTS = [
    'orchestrator',
    'document_agent',
    'patient_context',
    'clinical_analysis',
    'medical_research',
    'guidelines',
    'evidence_verification',
    'recommendation',
    'report_agent',
  ];
  // Test 1: Valid synthetic request and complete component execution.
  
  // Test 1: Valid synthetic request with strict component-status validation.
  await testCase(
    'Test 1: Valid synthetic case with successful execution or safe evidence block',
    async () => {
      const { status, json } = await postJson(ORCH_URL, {
        patient_id: 'PATIENT_001',
        case_id: 'CASE_001',
        request_type: 'clinical_analysis',
        jurisdiction: 'India',

        patient: {
          age: 55,
          sex: 'Male',
        },

        clinical_document: {
          document_type: 'radiology_report',
          finding: 'Suspicious lung lesion detected',
        },
      });

      assert(
        status === 200,
        `Expected HTTP 200, got ${status}: ${JSON.stringify(json)}`
      );

      assert(
        json?.agent_name === 'report',
        `Expected report envelope, got ${json?.agent_name}`
      );

      // Capture workflow ID for the clinician review test.
      capturedWorkflowId = json.workflow_id || null;

      assert(
        capturedWorkflowId,
        'Response did not contain a workflow_id'
      );

      assert(
        json.data?.doctor_review_status === 'pending_clinician_review',
        'Expected pending_clinician_review status'
      );

      const componentStatus = json.data?.component_status;

      assert(
        componentStatus && typeof componentStatus === 'object',
        'Missing component_status object'
      );

      console.log(
        `\n         Component statuses: ${JSON.stringify(componentStatus)}`
      );

      const reportedErrors = Array.isArray(json.errors)
        ? json.errors
        : [];

      if (reportedErrors.length > 0) {
        console.log(
          `         Component errors: ${JSON.stringify(reportedErrors)}`
        );
      }

      // Check that every required component has a recognized status.
      const missingComponents = [];
      const unexpectedStatuses = [];

      for (const component of REQUIRED_COMPONENTS) {
        const result = componentStatus[component];

        if (result === undefined || result === null) {
          missingComponents.push(component);
        } else if (
          !['success', 'blocked', 'failed', 'partial', 'needs_review', 'unknown'].includes(result)
        ) {
          unexpectedStatuses.push(`${component} (${String(result)})`);
        }
      }

      assert(
        missingComponents.length === 0,
        `Missing component statuses: ${missingComponents.join(', ')}`
      );

      assert(
        unexpectedStatuses.length === 0,
        `Unexpected component statuses: ${unexpectedStatuses.join(', ')}`
      );

      // Outcome 1: Every component completed successfully.
      const allComponentsSuccessful = REQUIRED_COMPONENTS.every(
        (component) => componentStatus[component] === 'success'
      );

      if (allComponentsSuccessful) {
        assert(
          json.data?.recommendation_status === 'success',
          `Expected recommendation_status success, got ${json.data?.recommendation_status}`
        );

        assert(
          json.status === 'success',
          `Expected report status success, got ${json.status}`
        );

        assert(
          reportedErrors.length === 0,
          `Unexpected component errors in successful workflow: ${JSON.stringify(reportedErrors)}`
        );

        console.log(
          '         Outcome: All components completed successfully.'
        );

        return;
      }

      // Outcome 2: Recommendation was intentionally blocked by the evidence gate.
      // When no approved non-synthetic RAG passages are provided to WF_01 directly,
      // WF_07 explicitly returns status "partial" so recommendation is safely blocked.
      const otherComponentsSuccessful = REQUIRED_COMPONENTS
        .filter((component) => component !== 'recommendation')
        .every((component) =>
          component === 'evidence_verification'
            ? ['success', 'partial'].includes(componentStatus[component])
            : componentStatus[component] === 'success'
        );

      const recommendationSafelyBlocked =
        componentStatus.recommendation === 'blocked' &&
        json.data?.recommendation_status === 'blocked';

      assert(
        otherComponentsSuccessful,
        `A component other than Recommendation Agent did not succeed: ${JSON.stringify(componentStatus)}`
      );

      assert(
        recommendationSafelyBlocked,
        `Workflow was incomplete for a reason other than the expected evidence-gate block. Recommendation status: ${componentStatus.recommendation}; report recommendation_status: ${json.data?.recommendation_status}`
      );

      assert(
        json.status === 'partial',
        `Expected report status partial for a safely blocked recommendation, got ${json.status}`
      );

      assert(
        reportedErrors.length > 0 &&
          reportedErrors.every(
            (error) => error?.code === 'evidence_gate_blocked'
          ),
        `Expected only evidence_gate_blocked errors, got: ${JSON.stringify(reportedErrors)}`
      );

      assert(
        typeof json.data?.recommendation_safety_notice === 'string' &&
          json.data.recommendation_safety_notice.trim().length > 0,
        'Missing recommendation safety notice for blocked recommendations'
      );

      console.log(
        '         Outcome: Recommendation safely blocked because verified evidence was insufficient.'
      );
    }
  );
  if (!INTEGRATION_ONLY) {
  // Test 2: Missing case_id must return HTTP 400.
  await testCase(
    'Test 2: Invalid request with omitted case_id returns HTTP 400',
    async () => {
      const { status, json } = await postJson(ORCH_URL, {
        patient_id: 'PATIENT_001',
        request_type: 'clinical_analysis',
      });

      assert(
        status === 400,
        `Expected HTTP 400, got ${status}: ${JSON.stringify(json)}`
      );

      assert(
        json.error === 'validation_error',
        `Expected validation_error, got ${json.error}`
      );
    }
  );

  // Test 3: Privacy Gate must block direct identifiers.
  await testCase(
    'Test 3: Privacy gate blocks direct identifier (HTTP 422)',
    async () => {
      const { status, json } = await postJson(ORCH_URL, {
        patient_id: 'PATIENT_001',
        case_id: 'CASE_PII_TEST',
        request_type: 'clinical_analysis',

        patient: {
          age: 55,
          sex: 'Male',
        },

        clinical_document: {
          document_type: 'clinical_note',
          finding:
            'Patient Name: John Doe, phone 555-0199, suspicious lung lesion.',
        },
      });

      assert(
        status === 422,
        `Expected HTTP 422, got ${status}: ${JSON.stringify(json)}`
      );

      assert(
        json.status === 'blocked',
        `Expected status=blocked, got ${json.status}`
      );
    }
  );

  // Test 4: Unknown patient must return explicit no-records wording.
  await testCase(
    'Test 4: Unknown patient returns explicit no-records-available status',
    async () => {
      const { status, json } = await postJson(ORCH_URL, {
        patient_id: 'PATIENT_999',
        case_id: 'CASE_NO_HX',
        request_type: 'clinical_analysis',

        patient: {
          age: 48,
          sex: 'Female',
        },

        clinical_document: {
          document_type: 'radiology_report',
          finding: 'Pulmonary nodule follow-up',
        },
      });

      assert(
        status === 200,
        `Expected HTTP 200, got ${status}: ${JSON.stringify(json)}`
      );

      assert(
        json.data?.patient_context?.message ===
          'No previous records available in the connected data sources',
        `Unexpected patient_context message: ${json.data?.patient_context?.message}`
      );
    }
  );
  }
  // Test 5: Clinician Review Gate must record a doctor decision.
  await testCase(
    'Test 5: Clinician Review Gate records doctor decision',
    async () => {
      assert(
        capturedWorkflowId,
        'Cannot test review gate because Test 1 did not return a workflow_id'
      );

      const { status, json } = await postJson(REVIEW_URL, {
        workflow_id: capturedWorkflowId,
        case_id: 'CASE_001',
        patient_id: 'PATIENT_001',
        reviewer_id: 'CLINICIAN_DEMO_01',
        decision: 'approved_with_edits',
        clinician_notes:
          'Reviewed synthetic report; correlate with chest CT and clinical exam.',
      });

      assert(
        status === 200,
        `Expected HTTP 200, got ${status}: ${JSON.stringify(json)}`
      );

      assert(
        json.status === 'recorded',
        `Expected status=recorded, got ${json.status}`
      );

      assert(
        json.human_approval_completed === true,
        'Expected human_approval_completed=true'
      );
    }
  );

  console.log('\n----------------------------------------');
  console.log(`CDSS Test Summary: ${passed} passed, ${failed} failed.`);
  console.log('----------------------------------------\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('\n[TEST RUNNER ERROR]', err.message);
  process.exit(1);
});
