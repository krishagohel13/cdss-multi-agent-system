import { loadEnv } from './lib/env.mjs';
import {
  TEST_ORCHESTRATOR_NAME,
  TEST_AGENT_NAME,
  buildFailureTestAgent,
  buildFailureTestOrchestrator,
} from './failure-test-workflows.mjs';

loadEnv();

const BASE_URL = (process.env.N8N_BASE_URL || '').replace(/\/+$/, '');
const API_KEY = (process.env.N8N_API_KEY || '').trim();
const APPLY = process.argv.includes('--apply');

const PRODUCTION_IDS = {
  WF_01_Main_Orchestrator: 'PK3VGl2zJeEWeUXA',
  WF_02_Document_Agent: 'dwNoTHleK5JRVUFQ',
  WF_03_Patient_Context_Agent: 'QjocVQjU4dbBbxU9',
  WF_04_Clinical_Analysis_Agent: 's66B9ElI1MPfO6lP',
  WF_05_Medical_Research_Agent: 'RcCMmvrouJzNirKh',
  WF_06_Guidelines_Agent: 'yZspV8duTuHNVvRk',
  WF_07_Evidence_Agent: '3CBdP1wlLhB3AqEz',
  WF_08_Recommendation_Agent: 'GcEuwJOsPksGGwgA',
  WF_09_Report_Agent: 'cYgwJBU0ztxlPR0H',
  WF_10_Clinician_Review_Gate: 'F6odJEhYMy3u0gJB',
};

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

async function listWorkflows() {
  const all = [];
  let cursor = null;

  do {
    const params = new URLSearchParams({ limit: '250' });
    if (cursor) params.set('cursor', cursor);

    const result = await request(`/workflows?${params}`);

    if (!Array.isArray(result.data)) {
      throw new Error('Unexpected workflow-list response.');
    }

    all.push(...result.data);
    cursor = result.nextCursor || null;
  } while (cursor);

  return all;
}

async function verifyProduction(snapshot) {
  const current = await listWorkflows();
  const byId = new Map(current.map((workflow) => [workflow.id, workflow]));

  for (const [name, previous] of snapshot) {
    const live = byId.get(previous.id);

    if (
      !live ||
      live.name !== name ||
      live.active !== previous.active
    ) {
      throw new Error(
        `Production workflow verification failed: ${name}`
      );
    }
  }

  console.log('[OK] All 10 production workflow IDs and active states unchanged.');
}

async function main() {
  if (!BASE_URL || !API_KEY) {
    throw new Error('N8N_BASE_URL or N8N_API_KEY is missing from .env.');
  }

  console.log('\nConnecting to n8n...');

  const workflows = await listWorkflows();
  const byId = new Map(workflows.map((workflow) => [workflow.id, workflow]));
  const byName = new Map(workflows.map((workflow) => [workflow.name, workflow]));

  const productionSnapshot = [];

  for (const [name, id] of Object.entries(PRODUCTION_IDS)) {
    const live = byId.get(id);

    if (!live || live.name !== name) {
      throw new Error(`Production workflow identity check failed: ${name}`);
    }

    productionSnapshot.push([
      name,
      { id: live.id, active: live.active === true },
    ]);
  }

  console.log('[OK] All 10 production workflows identified.');

  for (const name of [TEST_AGENT_NAME, TEST_ORCHESTRATOR_NAME]) {
    if (byName.has(name)) {
      throw new Error(
        `${name} already exists. Stopping to avoid modifying an existing workflow.`
      );
    }
  }

  console.log('[OK] Temporary workflow names are available.');

  const agent = buildFailureTestAgent();

  if (!agent.nodes?.length || !agent.connections) {
    throw new Error('Test agent definition is invalid.');
  }

  // A placeholder is sufficient for dry-run structure validation.
  const orchestrator = buildFailureTestOrchestrator(
    'DRY_RUN_TEST_AGENT_ID'
  );

  if (!orchestrator.nodes?.length || !orchestrator.connections) {
    throw new Error('Test orchestrator definition is invalid.');
  }

  console.log(`[OK] ${TEST_AGENT_NAME}: ${agent.nodes.length} nodes.`);
  console.log(
    `[OK] ${TEST_ORCHESTRATOR_NAME}: ${orchestrator.nodes.length} nodes.`
  );

  if (!APPLY) {
    console.log('\nDRY RUN COMPLETE. No live workflow was changed.');
    console.log('Review the checks above before applying.');
    return;
  }

  let agentId = null;
  let orchestratorId = null;
  let agentActivated = false;
  let orchestratorActivated = false;

  try {
    console.log('\nCreating temporary failing agent...');

    const createdAgent = await request('/workflows', {
      method: 'POST',
      body: {
        name: agent.name,
        nodes: agent.nodes,
        connections: agent.connections,
        settings: agent.settings || { executionOrder: 'v1' },
      },
    });

    agentId = createdAgent.id;

    if (!agentId) {
      throw new Error('n8n did not return the test-agent ID.');
    }

    console.log(`[OK] Test agent created: ${agentId}`);

    console.log('\nCreating isolated test orchestrator...');

    const testOrchestrator = buildFailureTestOrchestrator(agentId);

    const createdOrchestrator = await request('/workflows', {
      method: 'POST',
      body: {
        name: testOrchestrator.name,
        nodes: testOrchestrator.nodes,
        connections: testOrchestrator.connections,
        settings: testOrchestrator.settings || { executionOrder: 'v1' },
      },
    });

    orchestratorId = createdOrchestrator.id;

    if (!orchestratorId) {
      throw new Error('n8n did not return the test-orchestrator ID.');
    }

    console.log(`[OK] Test orchestrator created: ${orchestratorId}`);

    console.log('\nActivating temporary test agent...');

    await request(`/workflows/${agentId}/activate`, {
      method: 'POST',
    });

    agentActivated = true;

    console.log('\nActivating temporary test orchestrator...');

    await request(`/workflows/${orchestratorId}/activate`, {
      method: 'POST',
    });

    orchestratorActivated = true;

    const verifiedAgent = await request(`/workflows/${agentId}`);
    const verifiedOrchestrator = await request(
      `/workflows/${orchestratorId}`
    );

    if (
      verifiedAgent.name !== TEST_AGENT_NAME ||
      verifiedOrchestrator.name !== TEST_ORCHESTRATOR_NAME ||
      verifiedOrchestrator.active !== true
    ) {
      throw new Error('Temporary workflow post-deployment verification failed.');
    }

    await verifyProduction(productionSnapshot);

    console.log('\nTEMPORARY DEPLOYMENT VERIFIED.');
    console.log(`Test agent ID: ${agentId}`);
    console.log(`Test orchestrator ID: ${orchestratorId}`);
    console.log(
      `Test webhook: ${BASE_URL}/webhook/cdss/failure-injection-test`
    );
    console.log('\nProduction workflows were not intentionally modified.');
    console.log('Keep these IDs for the runtime test and cleanup.');
  } catch (error) {
    console.error(`\nDeployment failed: ${error.message}`);
    console.error('Attempting cleanup of temporary workflows only...');

    const temporaryWorkflows = [
      {
        id: orchestratorId,
        name: TEST_ORCHESTRATOR_NAME,
        activated: orchestratorActivated,
      },
      {
        id: agentId,
        name: TEST_AGENT_NAME,
        activated: agentActivated,
      },
    ];

    for (const workflow of temporaryWorkflows) {
      if (!workflow.id) continue;

      if (workflow.activated) {
        try {
          await request(`/workflows/${workflow.id}/deactivate`, {
            method: 'POST',
          });
          console.log(`[DEACTIVATED] ${workflow.name}`);
        } catch (cleanupError) {
          console.error(
            `Could not deactivate ${workflow.name}: ${cleanupError.message}`
          );
        }
      }

      try {
        await request(`/workflows/${workflow.id}`, { method: 'DELETE' });
        console.log(`[CLEANED] ${workflow.name}`);
      } catch (cleanupError) {
        console.error(
          `Could not delete ${workflow.name}: ${cleanupError.message}`
        );
      }
    }

    throw error;
  }
}

main().catch((error) => {
  console.error(`\nSTOPPED: ${error.message}`);
  process.exitCode = 1;
});

