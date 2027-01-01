import fs from 'node:fs';
import path from 'node:path';
import { CDSS_CONFIG } from '../config/cdss.config.mjs';
import { loadEnv } from './lib/env.mjs';
import { buildWf01MainOrchestrator } from './generators/wf01-main-orchestrator.mjs';

loadEnv();

const BASE_URL = (process.env.N8N_BASE_URL || '').replace(/\/+$/, '');
const API_KEY = (process.env.N8N_API_KEY || '').trim();
const APPLY = process.argv.includes('--apply');

const EXPECTED_IDS = {
  WF_02_Document_Agent: 'dwNoTHleK5JRVUFQ',
  WF_03_Patient_Context_Agent: 'QjocVQjU4dbBbxU9',
  WF_04_Clinical_Analysis_Agent: 's66B9ElI1MPfO6lP',
  WF_05_Medical_Research_Agent: 'RcCMmvrouJzNirKh',
  WF_06_Guidelines_Agent: 'yZspV8duTuHNVvRk',
  WF_07_Evidence_Agent: '3CBdP1wlLhB3AqEz',
  WF_08_Recommendation_Agent: 'GcEuwJOsPksGGwgA',
  WF_09_Report_Agent: 'cYgwJBU0ztxlPR0H',
  WF_10_Clinician_Review_Gate: 'F6odJEhYMy3u0gJB',
  WF_01_Main_Orchestrator: 'PK3VGl2zJeEWeUXA',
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

async function main() {
  if (!BASE_URL || !API_KEY) {
    throw new Error('N8N_BASE_URL or N8N_API_KEY is missing from .env.');
  }

  const credentialId = (process.env.GEMINI_CREDENTIAL_ID || '').trim();

  if (!credentialId || credentialId.startsWith('AIza') ||
      credentialId === 'REPLACE_WITH_GEMINI_CRED_ID') {
    throw new Error('A valid n8n Gemini credential ID is required.');
  }

  console.log('\nChecking existing workflow IDs...');

  const workflows = await listWorkflows();
  const byId = new Map(workflows.map((w) => [w.id, w]));

  for (const [name, id] of Object.entries(EXPECTED_IDS)) {
    const live = byId.get(id);

    if (!live || live.name !== name) {
      throw new Error(`ID verification failed for ${name} (${id}).`);
    }

    console.log(`  [OK] ${name}`);
  }

  console.log('\nChecking existing WF_01 backup...');

  const backupPathFile = path.resolve(
    process.cwd(),
    'backups',
    'latest-backup-path.txt'
  );

  if (!fs.existsSync(backupPathFile)) {
    throw new Error('Latest backup path file is missing.');
  }

  const backupFolder = fs.readFileSync(backupPathFile, 'utf8').trim();
  const backupFile = path.resolve(
    process.cwd(),
    backupFolder,
    'WF_01_Main_Orchestrator_PK3VGl2zJeEWeUXA.json'
  );

  if (!fs.existsSync(backupFile)) {
    throw new Error('WF_01 backup JSON is missing.');
  }

  const backup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));

  if (
    backup.id !== EXPECTED_IDS.WF_01_Main_Orchestrator ||
    backup.name !== CDSS_CONFIG.workflows.orchestrator
  ) {
    throw new Error('WF_01 backup identity verification failed.');
  }

  console.log('  [OK] WF_01 backup verified.');

  console.log('\nBuilding updated orchestrator...');

  const cfg = {
    ...CDSS_CONFIG,
    gemini: {
      ...CDSS_CONFIG.gemini,
      defaultModel: process.env.GEMINI_MODEL || CDSS_CONFIG.gemini.defaultModel,
      fixerModel: process.env.GEMINI_FIXER_MODEL || CDSS_CONFIG.gemini.fixerModel,
      credentialId,
      credentialName:
        process.env.GEMINI_CREDENTIAL_NAME || CDSS_CONFIG.gemini.credentialName,
    },
  };

  const generated = buildWf01MainOrchestrator(cfg, EXPECTED_IDS);

  for (const node of generated.nodes) {
    if (node.type !== 'n8n-nodes-base.executeWorkflow') continue;

    const targetId = node.parameters?.workflowId?.value;

    if (!Object.values(EXPECTED_IDS).includes(targetId) ||
        targetId === EXPECTED_IDS.WF_01_Main_Orchestrator) {
      throw new Error(`Invalid sub-workflow reference in node: ${node.name}`);
    }
  }

  if (generated.nodes.length !== 36) {
    throw new Error(
      `Unexpected generated node count: ${generated.nodes.length}; expected 36.`
    );
  }

  const orchestratorId = EXPECTED_IDS.WF_01_Main_Orchestrator;
  const live = await request(`/workflows/${orchestratorId}`);

  if (live.id !== orchestratorId ||
      live.name !== CDSS_CONFIG.workflows.orchestrator) {
    throw new Error('Live orchestrator identity check failed.');
  }

  const wasActive = live.active === true;

  console.log(`  Generated nodes: ${generated.nodes.length}`);
  console.log(`  Existing nodes:  ${live.nodes.length}`);
  console.log(`  Existing active state: ${wasActive}`);
  console.log('  All sub-workflow references verified.');

  if (!APPLY) {
    console.log('\nDRY RUN COMPLETE. No live workflow was changed.');
    console.log('To perform the update after reviewing this output, run:');
    console.log('node .\\src\\deploy-wf01-only.mjs --apply');
    return;
  }

  console.log('\nUpdating ONLY WF_01_Main_Orchestrator...');

  const payload = {
    name: generated.name,
    nodes: generated.nodes,
    connections: generated.connections,
    settings: generated.settings || { executionOrder: 'v1' },
  };

  await request(`/workflows/${orchestratorId}`, {
    method: 'PUT',
    body: payload,
  });

  const verified = await request(`/workflows/${orchestratorId}`);

  if (
    verified.id !== orchestratorId ||
    verified.name !== generated.name ||
    verified.nodes.length !== generated.nodes.length ||
    verified.active !== wasActive
  ) {
    throw new Error(
      'Post-update verification failed. Check n8n and the saved backup.'
    );
  }

  console.log('\nUPDATE VERIFIED.');
  console.log('  Updated workflow: WF_01_Main_Orchestrator');
  console.log('  Other workflows modified: 0');
  console.log(`  Active state preserved: ${verified.active}`);
}

main().catch((error) => {
  console.error('\n[FAILED]', error.message);
  process.exitCode = 1;
});

