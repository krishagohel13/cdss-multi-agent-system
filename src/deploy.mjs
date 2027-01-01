import fs from 'node:fs';
import path from 'node:path';
import { CDSS_CONFIG } from '../config/cdss.config.mjs';
import { loadEnv } from './lib/env.mjs';
import { buildWf01MainOrchestrator } from './generators/wf01-main-orchestrator.mjs';
import { buildSubWorkflows, writeWorkflowFiles } from './generate.mjs';
loadEnv();
const BASE_URL = (process.env.N8N_BASE_URL || 'http://localhost:5678').replace(/\/+$/, '');
const API_KEY = (process.env.N8N_API_KEY || '').trim();
const ACTIVATE = String(process.env.ACTIVATE_WORKFLOWS || 'true').toLowerCase() === 'true';

// Send authenticated requests to the n8n REST API.
async function n8nRequest(endpoint, options = {}) {
  const response = await fetch(`${BASE_URL}/api/v1${endpoint}`, {
    ...options,
    headers: {
      'X-N8N-API-KEY': API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...options.headers,
    },
    body: options.body
      ? JSON.stringify(options.body)
      : undefined,
  });

  const responseText = await response.text();

  let result = {};
  if (responseText) {
    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error(
        `n8n returned an invalid JSON response (HTTP ${response.status}).`
      );
    }
  }

  if (!response.ok) {
    throw new Error(
      `n8n API request failed (HTTP ${response.status}): ${
        result.message || responseText || response.statusText
      }`
    );
  }

  return result;
}

// Retrieve all existing workflows, following pagination.
async function listAllWorkflows() {
  const workflows = [];
  let cursor = null;

  do {
    const params = new URLSearchParams({ limit: '250' });

    if (cursor) {
      params.set('cursor', cursor);
    }

    const response = await n8nRequest(
      `/workflows?${params.toString()}`
    );

    if (!Array.isArray(response.data)) {
      throw new Error('Unexpected response while listing n8n workflows.');
    }

    workflows.push(...response.data);

    cursor = response.nextCursor || null;
  } while (cursor);

  return workflows;
}
if (!API_KEY || API_KEY === 'your_n8n_api_key_here') {
  console.error('\n[ERROR] N8N_API_KEY is missing.');
  console.error('1. Copy .env.example to .env');
  console.error('2. In n8n, open Settings -> n8n API -> Create an API key');
  console.error('3. Paste it into .env as N8N_API_KEY=... and re-run `npm run deploy`\n');
  process.exit(1);
}
async function resolveGeminiCredential() {
  // Prefer the explicitly configured Gemini credential ID.
  if (
    process.env.GEMINI_CREDENTIAL_ID &&
    process.env.GEMINI_CREDENTIAL_ID.trim()
  ) {
    return {
      id: process.env.GEMINI_CREDENTIAL_ID.trim(),
      name: process.env.GEMINI_CREDENTIAL_NAME || 'Google Gemini(PaLM) Api account',
      source: 'env',
    };
  }
  // Try automatic discovery if the n8n API permits credential listing.
  try {
    const resp = await n8nRequest('/credentials?limit=100');
    const creds = Array.isArray(resp?.data)
      ? resp.data
      : Array.isArray(resp)
        ? resp
        : [];
    const match = creds.find((c) => c.type === 'googlePalmApi');
    if (match) {
      return {
        id: match.id,
        name: match.name,
        source: 'auto-detected',
      };
    }
  } catch (err) {
    console.log(
      `[INFO] Could not query /api/v1/credentials (${err.status || err.message}).`
    );
  }
  return {
    id: CDSS_CONFIG.gemini.credentialId,
    name: CDSS_CONFIG.gemini.credentialName,
    source: 'config',
  };
}
async function upsertWorkflow(wf, existingByName) {
  const payload = {
    name: wf.name,
    nodes: wf.nodes,
    connections: wf.connections,
    settings: wf.settings || { executionOrder: 'v1' },
  };
  const existing = existingByName.get(wf.name);
  if (existing) {
    const updated = await n8nRequest(`/workflows/${existing.id}`, {
      method: 'PUT',
      body: payload,
    });
    return { action: 'updated', id: updated.id || existing.id, name: wf.name };
  }
  const created = await n8nRequest('/workflows', {
    method: 'POST',
    body: payload,
  });
  return { action: 'created', id: created.id, name: wf.name };
}
async function activateWorkflow(id, name) {
  try {
    await n8nRequest(`/workflows/${id}/activate`, { method: 'POST' });
    return true;
  } catch (err) {
    console.warn(`[WARN] Could not activate ${name} (${id}): ${err.message}`);
    return false;
  }
}
async function main() {
  console.log(`\nConnecting to n8n at ${BASE_URL}...`);
  const existingList = await listAllWorkflows();
  const existingByName = new Map(existingList.map((w) => [w.name, w]));
  console.log(`Found ${existingList.length} existing workflow(s) on your n8n instance.`);
  const cred = await resolveGeminiCredential();
  
if (!cred.id || cred.id === 'REPLACE_WITH_GEMINI_CRED_ID') {
  console.warn('\n[WARN] No valid Gemini credential ID was found.');
  console.warn('Configure GEMINI_CREDENTIAL_ID in your .env file.');
  console.warn('Use the credential ID from n8n -> Credentials -> Google Gemini.\n');
} else {
  console.log(
    `Using Gemini credential (${cred.source}): "${cred.name}" (id: ${cred.id})`
  );
} 
const runtimeCfg = {
  ...CDSS_CONFIG,
  gemini: {
    defaultModel: process.env.GEMINI_MODEL || CDSS_CONFIG.gemini.defaultModel,
    fixerModel: process.env.GEMINI_FIXER_MODEL || CDSS_CONFIG.gemini.fixerModel,
    credentialId: cred.id,
    credentialName: cred.name,
  },
};
  // Phase 1: Deploy sub-workflows + review gate so we capture real server-assigned IDs
  const subWorkflows = buildSubWorkflows(runtimeCfg);
  const workflowIds = {};
  const deployed = [];
  console.log('\nPhase 1: Deploying modular CDSS agent sub-workflows (WF_02 .. WF_10)...');
  for (const wf of subWorkflows) {
    const res = await upsertWorkflow(wf, existingByName);
    workflowIds[wf.name] = res.id;
    deployed.push(res);
    console.log(`  [${res.action.toUpperCase()}] ${res.name} -> id: ${res.id}`);
  }
  // Phase 2: Build WF_01_Main_Orchestrator with real sub-workflow IDs wired in, then upsert
  console.log('\nPhase 2: Deploying WF_01_Main_Orchestrator with wired sub-workflow IDs...');
  const orchestratorWf = buildWf01MainOrchestrator(runtimeCfg, workflowIds);
  const orchRes = await upsertWorkflow(orchestratorWf, existingByName);
  workflowIds[orchestratorWf.name] = orchRes.id;
  deployed.unshift(orchRes);
  console.log(`  [${orchRes.action.toUpperCase()}] ${orchRes.name} -> id: ${orchRes.id}`);
  // Save resolved workflow JSONs locally too so ./workflows reflects the exact deployed IDs
  writeWorkflowFiles([orchestratorWf, ...subWorkflows]);
  // Phase 3: Activate sub-workflows first (required by n8n v3.x before publishing orchestrator), then orchestrator
  if (ACTIVATE) {
    console.log('\nPhase 3: Publishing/activating sub-workflows and orchestrator...');
    for (const wf of subWorkflows) {
      await activateWorkflow(workflowIds[wf.name], wf.name);
    }
    await activateWorkflow(orchRes.id, orchestratorWf.name);
  }
  const manifest = {
    deployed_at: new Date().toISOString(),
    n8n_base_url: BASE_URL,
    gemini_credential: cred,
    webhooks: {
      orchestrator_production: `${BASE_URL}/webhook/${runtimeCfg.webhooks.orchestratorPath}`,
      orchestrator_test: `${BASE_URL}/webhook-test/${runtimeCfg.webhooks.orchestratorPath}`,
      clinician_review_production: `${BASE_URL}/webhook/${runtimeCfg.webhooks.clinicianReviewPath}`,
      clinician_review_test: `${BASE_URL}/webhook-test/${runtimeCfg.webhooks.clinicianReviewPath}`,
    },
    workflows: workflowIds,
  };
  fs.writeFileSync(
    path.resolve(process.cwd(), 'deployment-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8'
  );
  console.log('\nDeployment complete! Saved deployment-manifest.json.');
  console.log(`Orchestrator Webhook URL: ${manifest.webhooks.orchestrator_production}`);
  console.log(`Clinician Review URL:     ${manifest.webhooks.clinician_review_production}`);
  console.log('\nNext step: Run `npm run test:cdss` to execute the synthetic test suite.\n');
}
main().catch((err) => {
  console.error('\n[DEPLOY FAILED]', err.message);
  process.exit(1);
});