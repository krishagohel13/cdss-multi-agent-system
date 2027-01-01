import { loadEnv } from './lib/env.mjs';
import {
  buildFailureTestAgent,
  buildFailureTestOrchestrator,
  TEST_AGENT_NAME,
  TEST_ORCHESTRATOR_NAME,
} from './failure-test-workflows.mjs';

loadEnv();

const BASE_URL = (process.env.N8N_BASE_URL || '').replace(/\/+$/, '');
const API_KEY = (process.env.N8N_API_KEY || '').trim();

const AGENT_ID = 'ZviOnr6sKh8l0v9y';
const ORCHESTRATOR_ID = '2lk0jzfAsZIVzI3l';

async function request(endpoint, options = {}) {
  const response = await fetch(`${BASE_URL}/api/v1${endpoint}`, {
    ...options,
    headers: {
      'X-N8N-API-KEY': API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const raw = await response.text();
  let data = {};

  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`Invalid JSON from n8n (HTTP ${response.status}).`);
    }
  }

  if (!response.ok) {
    throw new Error(
      `n8n API error ${response.status}: ${data.message || raw}`
    );
  }

  return data;
}

async function main() {
  if (!BASE_URL || !API_KEY) {
    throw new Error('n8n credentials are missing from .env.');
  }

  console.log('Checking existing temporary workflows...');

  const agentLive = await request(`/workflows/${AGENT_ID}`);
  const orchestratorLive = await request(`/workflows/${ORCHESTRATOR_ID}`);

  if (
    agentLive.name !== TEST_AGENT_NAME ||
    orchestratorLive.name !== TEST_ORCHESTRATOR_NAME
  ) {
    throw new Error('Workflow ID/name verification failed. Stopping.');
  }

  if (agentLive.active || orchestratorLive.active) {
    throw new Error('A temporary workflow is active. Stopping safely.');
  }

  console.log('[OK] Both workflows exist and are inactive.');

  const agent = buildFailureTestAgent();
  const orchestrator = buildFailureTestOrchestrator(AGENT_ID);

  console.log('Updating temporary agent...');

  await request(`/workflows/${AGENT_ID}`, {
    method: 'PUT',
    body: {
      name: agent.name,
      nodes: agent.nodes,
      connections: agent.connections,
      settings: agent.settings || { executionOrder: 'v1' },
    },
  });

  console.log('[OK] Agent configuration updated.');

  console.log('Updating temporary orchestrator...');

  await request(`/workflows/${ORCHESTRATOR_ID}`, {
    method: 'PUT',
    body: {
      name: orchestrator.name,
      nodes: orchestrator.nodes,
      connections: orchestrator.connections,
      settings: orchestrator.settings || { executionOrder: 'v1' },
    },
  });

  console.log('[OK] Orchestrator configuration updated.');

  const agentCheck = await request(`/workflows/${AGENT_ID}`);
  const orchestratorCheck = await request(`/workflows/${ORCHESTRATOR_ID}`);

  if (agentCheck.active || orchestratorCheck.active) {
    throw new Error('Unexpected activation detected. Stop and inspect.');
  }

  const trigger = agentCheck.nodes.find(
    (node) => node.type === 'n8n-nodes-base.executeWorkflowTrigger'
  );

  if (!trigger?.parameters?.workflowInputs?.values?.some(
    (item) => item.name === 'test_input' && item.type === 'string'
  )) {
    throw new Error('Agent trigger input verification failed.');
  }

  const executeNode = orchestratorCheck.nodes.find(
    (node) => node.name === 'Call Deliberately Failing Test Agent'
  );

  if (
    executeNode?.parameters?.workflowInputs?.value?.test_input !==
    'failure-injection'
  ) {
    throw new Error('Orchestrator input mapping verification failed.');
  }

  console.log('\nREPAIR VERIFIED.');
  console.log('Agent ID:', AGENT_ID);
  console.log('Orchestrator ID:', ORCHESTRATOR_ID);
  console.log('Both workflows remain inactive.');
  console.log('Production workflows were not modified.');
}

main().catch((error) => {
  console.error('\nREPAIR FAILED:', error.message);
  process.exitCode = 1;
});