import fs from 'node:fs';
import path from 'node:path';

const workflowsDir = path.resolve(process.cwd(), 'workflows');
const files = fs.readdirSync(workflowsDir).filter((f) => f.endsWith('.json')).sort();

if (files.length !== 10) {
  throw new Error(`Expected 10 workflow JSON files, found ${files.length}`);
}

const byName = new Map();
let errors = 0;

function fail(wfName, msg) {
  console.error(`  [ERROR] ${wfName}: ${msg}`);
  errors++;
}

for (const file of files) {
  const wf = JSON.parse(fs.readFileSync(path.join(workflowsDir, file), 'utf8'));
  byName.set(wf.name, wf);

  const nodeNames = new Set(wf.nodes.map((n) => n.name));
  if (nodeNames.size !== wf.nodes.length) {
    fail(wf.name, 'Duplicate node names detected');
  }

  // 1. Validate all connections reference real nodes
  for (const [src, typesObj] of Object.entries(wf.connections || {})) {
    if (!nodeNames.has(src)) fail(wf.name, `Connection source "${src}" does not exist`);
    for (const [connType, branches] of Object.entries(typesObj || {})) {
      for (const branch of branches || []) {
        for (const edge of branch || []) {
          if (!nodeNames.has(edge.node)) {
            fail(wf.name, `Connection target "${edge.node}" (${connType}) does not exist`);
          }
        }
      }
    }
  }

  // 2. Validate every continueErrorOutput node has output(1) wired
  for (const node of wf.nodes) {
    if (node.onError === 'continueErrorOutput') {
      const mainBranches = wf.connections?.[node.name]?.main || [];
      if (!mainBranches[1] || mainBranches[1].length === 0) {
        fail(wf.name, `Node "${node.name}" has onError=continueErrorOutput but output(1) is unwired`);
      }
    }

    // 3. Validate embedded JavaScript in Code nodes parses cleanly
    if (node.type === 'n8n-nodes-base.code' && node.parameters?.jsCode) {
      try {
        new Function('$input', '$json', '$', '$now', node.parameters.jsCode);
      } catch (err) {
        fail(wf.name, `Code node "${node.name}" JS syntax error: ${err.message}`);
      }
    }

    // 4. Validate JSON Schema in outputParserStructured parses cleanly
    if (node.type === '@n8n/n8n-nodes-langchain.outputParserStructured' && node.parameters?.inputSchema) {
      try {
        JSON.parse(node.parameters.inputSchema);
      } catch (err) {
        fail(wf.name, `Structured output parser "${node.name}" invalid JSON schema: ${err.message}`);
      }
    }
  }
}

// 5. Cross-verify WF_01 Execute Workflow input contracts match WF_02..WF_09 triggers
const orch = byName.get('WF_01_Main_Orchestrator');
for (const node of orch.nodes) {
  if (node.type !== 'n8n-nodes-base.executeWorkflow') continue;
  const targetName = node.parameters?.workflowId?.cachedResultName;
  const targetWf = byName.get(targetName);
  if (!targetWf) {
    fail('WF_01_Main_Orchestrator', `Missing target workflow "${targetName}"`);
    continue;
  }
  const trigger = targetWf.nodes.find((n) => n.type === 'n8n-nodes-base.executeWorkflowTrigger');
  if (!trigger) {
    fail(targetName, 'Missing executeWorkflowTrigger');
    continue;
  }
  const triggerKeys = new Set((trigger.parameters?.workflowInputs?.values || []).map((v) => v.name));
  const callerKeys = new Set(Object.keys(node.parameters?.workflowInputs?.value || {}));
  for (const k of triggerKeys) {
    if (!callerKeys.has(k)) {
      fail('WF_01_Main_Orchestrator', `Call to "${targetName}" is missing trigger input "${k}"`);
    }
  }
  for (const k of callerKeys) {
    if (!triggerKeys.has(k)) {
      fail('WF_01_Main_Orchestrator', `Call to "${targetName}" passes undeclared input "${k}"`);
    }
  }
}

if (errors > 0) {
  console.error(`\nValidation FAILED with ${errors} error(s).\n`);
  process.exit(1);
}

console.log(`\nValidation PASSED: all ${files.length} workflows verified (connections, error outputs, JS syntax, JSON schemas, and sub-workflow contracts).\n`);
