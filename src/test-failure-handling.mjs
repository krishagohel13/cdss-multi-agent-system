
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const workflowPath = path.resolve(
  process.cwd(),
  'workflows',
  'WF_01_Main_Orchestrator.json'
);

const wf = JSON.parse(fs.readFileSync(workflowPath, 'utf8'));
const nodes = new Map(wf.nodes.map((node) => [node.name, node]));
const connections = wf.connections || {};

let passed = 0;
let failed = 0;

function test(name, callback) {
  try {
    callback();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${error.message}`);
  }
}

function getNode(name) {
  const node = nodes.get(name);
  assert.ok(node, `Missing node: ${name}`);
  return node;
}

function hasConnection(source, outputIndex, target) {
  const branches = connections[source]?.main || [];
  return (branches[outputIndex] || []).some(
    (edge) => edge.node === target
  );
}

console.log('\nCDSS Failure-Handling Configuration Tests');
console.log('-----------------------------------------');

test('WF_01 orchestrator exists', () => {
  assert.equal(wf.name, 'WF_01_Main_Orchestrator');
});

test('Shared HTTP 502 response node exists', () => {
  getNode('Respond 502 Agent Execution Failed');
});

test('502 response uses JSON format', () => {
  const node = getNode('Respond 502 Agent Execution Failed');
  assert.equal(node.parameters.respondWith, 'json');
  assert.equal(node.parameters.options.responseCode, 502);
});

test('502 response identifies technical failure', () => {
  const node = getNode('Respond 502 Agent Execution Failed');
  const body = node.parameters.responseBody;

  assert.ok(body.includes('agent_execution_failed'));
  assert.ok(body.includes('failed_stage'));
  assert.ok(body.includes('clinician_review_required'));
});

test('502 response does not claim a successful clinical report', () => {
  const node = getNode('Respond 502 Agent Execution Failed');
  assert.ok(
    node.parameters.responseBody.includes(
      'No successful clinical report is available'
    )
  );
});

const requiredGates = [
  'If Document Agent Succeeded',
  'If Patient Context Succeeded',
  'If Clinical Analysis Succeeded',
  'If Medical Research Succeeded',
  'If Guidelines Succeeded',
  'If Evidence Agent Succeeded',
  'If Recommendation Agent Succeeded',
  'If Report Succeeded',
];

test('All eight agent success gates exist', () => {
  for (const name of requiredGates) {
    getNode(name);
  }
});

test('Every agent failure branch connects to HTTP 502', () => {
  for (const name of requiredGates) {
    assert.ok(
      hasConnection(name, 1, 'Respond 502 Agent Execution Failed'),
      `${name} false output is not connected to HTTP 502`
    );
  }
});

test('Document Agent success branch reaches privacy gate', () => {
  assert.ok(
    hasConnection('If Document Agent Succeeded', 0, 'If Privacy Gate Passed')
  );
});

test('Privacy gate blocked branch remains HTTP 422', () => {
  assert.ok(
    hasConnection('If Privacy Gate Passed', 1, 'Respond 422 Privacy Gate Blocked')
  );
});

test('Evidence success branch reaches evidence sufficiency gate', () => {
  assert.ok(
    hasConnection('If Evidence Agent Succeeded', 0, 'If Evidence Sufficient')
  );
});

test('Recommendation blocked envelope still reaches report processing', () => {
  assert.ok(
    hasConnection(
      'Return Recommendation Blocked Envelope',
      0,
      'Recommendation Result'
    )
  );
});

test('Report success branch reaches HTTP 200 response', () => {
  assert.ok(
    hasConnection(
      'If Report Succeeded',
      0,
      'Respond 200 Traceable Draft Report'
    )
  );
});

console.log('\n-----------------------------------------');
console.log(`Failure-Handling Tests: ${passed} passed, ${failed} failed.`);
console.log('-----------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
