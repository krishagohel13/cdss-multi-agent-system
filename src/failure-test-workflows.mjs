import {
  addNode,
  connect,
  createWorkflowSkeleton,
  makeWebhook,
  makeExecuteWorkflow,
  makeRespond,
  makeCode,
} from './lib/n8n-builders.mjs';

export const TEST_ORCHESTRATOR_NAME = 'CDSS_FAILURE_TEST_ORCHESTRATOR';
export const TEST_AGENT_NAME = 'CDSS_FAILURE_TEST_AGENT';
export const TEST_WEBHOOK_PATH = 'cdss/failure-injection-test';

export function buildFailureTestAgent() {
  const wf = createWorkflowSkeleton(TEST_AGENT_NAME);

  addNode(wf, {
    name: 'When Executed by Another Workflow',
    type: 'n8n-nodes-base.executeWorkflowTrigger',
    typeVersion: 1.1,
    position: [240, 300],
    parameters: {
      workflowInputs: {
        values: [
          {
            name: 'test_input',
            type: 'string',
          },
        ],
      },
    },
  });

  addNode(wf, makeCode({
    name: 'Deliberately Throw Test Error',
    position: [500, 300],
    jsCode: "throw new Error('CDSS_FAILURE_INJECTION_EXPECTED_ERROR');",
  }));

  connect(wf, 'When Executed by Another Workflow', 'Deliberately Throw Test Error');

  return wf;
}

export function buildFailureTestOrchestrator(agentId) {
  if (!agentId) {
    throw new Error('A real test-agent workflow ID is required.');
  }

  const wf = createWorkflowSkeleton(TEST_ORCHESTRATOR_NAME);

  addNode(wf, makeWebhook({
    name: 'Failure Test Webhook',
    path: TEST_WEBHOOK_PATH,
    method: 'POST',
    responseMode: 'responseNode',
    position: [200, 300],
  }));

  addNode(wf, makeExecuteWorkflow({
    name: 'Call Deliberately Failing Test Agent',
    targetWorkflowName: TEST_AGENT_NAME,
    placeholderId: agentId,
    inputs: {
      test_input: {
        type: 'string',
        value: 'failure-injection',
      },
    },
    position: [480, 300],
    continueOnError: true,
    retry: false,
  }));

  addNode(wf, makeCode({
    name: 'Mark Unexpected Success',
    position: [780, 180],
    jsCode: "return [{ json: { status: 'unexpected_success', message: 'The deliberately failing test agent unexpectedly succeeded.' } }];",
  }));

  addNode(wf, makeCode({
    name: 'Mark Caught Agent Failure',
    position: [780, 420],
    jsCode: "return [{ json: { status: 'error', error: 'agent_execution_failed', failed_stage: 'CDSS_FAILURE_TEST_AGENT', message: 'The deliberately failing test agent error reached the error output.' } }];",
  }));

  addNode(wf, makeRespond({
    name: 'Respond 502 Test Failure',
    responseCode: 502,
    responseBody: '={{ $json }}',
    position: [1100, 420],
  }));

  addNode(wf, makeRespond({
    name: 'Respond 200 Unexpected Success',
    responseCode: 200,
    responseBody: '={{ $json }}',
    position: [1100, 180],
  }));

  connect(wf, 'Failure Test Webhook', 'Call Deliberately Failing Test Agent');
  connect(wf, 'Call Deliberately Failing Test Agent', 'Mark Unexpected Success', { fromIndex: 0 });
  connect(wf, 'Call Deliberately Failing Test Agent', 'Mark Caught Agent Failure', { fromIndex: 1 });
  connect(wf, 'Mark Unexpected Success', 'Respond 200 Unexpected Success');
  connect(wf, 'Mark Caught Agent Failure', 'Respond 502 Test Failure');

  return wf;
}