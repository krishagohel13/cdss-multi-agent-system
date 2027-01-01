
import crypto from 'node:crypto';

/**
 * Deterministic UUID generator seeded from workflow + node name
 * so regenerating workflows produces clean, diff-friendly IDs.
 */
export function deterministicId(seed) {
  const hash = crypto.createHash('sha256').update(seed).digest('hex');

  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '4' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}

export function createWorkflowSkeleton(name, settings = {}) {
  return {
    name,
    nodes: [],
    connections: {},
    settings: {
      executionOrder: 'v1',
      ...settings,
    },
  };
}

export function addNode(wf, node) {
  wf.nodes.push({
    id: node.id || deterministicId(`${wf.name}::${node.name}`),
    ...node,
  });

  return node.name;
}

/**
 * Wire source node output to target node input.
 */
export function connect(
  wf,
  fromNode,
  toNode,
  { type = 'main', fromIndex = 0, toIndex = 0 } = {}
) {
  if (!wf.connections[fromNode]) {
    wf.connections[fromNode] = {};
  }

  if (!wf.connections[fromNode][type]) {
    wf.connections[fromNode][type] = [];
  }

  while (wf.connections[fromNode][type].length <= fromIndex) {
    wf.connections[fromNode][type].push([]);
  }

  wf.connections[fromNode][type][fromIndex].push({
    node: toNode,
    type,
    index: toIndex,
  });
}

export function makeWebhook({
  name = 'Webhook',
  path,
  method = 'POST',
  responseMode = 'responseNode',
  position = [0, 300],
  webhookId,
}) {
  return {
    name,
    type: 'n8n-nodes-base.webhook',
    typeVersion: 2.1,
    position,
    webhookId: webhookId || deterministicId(`webhook::${path}`),
    parameters: {
      httpMethod: method,
      path,
      responseMode,
      options: {},
    },
  };
}

export function makeRespond({
  name,
  responseCode = 200,
  responseBody,
  position = [0, 300],
}) {
  return {
    name,
    type: 'n8n-nodes-base.respondToWebhook',
    typeVersion: 1.5,
    position,
    parameters: {
      respondWith: 'json',
      responseBody,
      options: {
        responseCode,
        responseHeaders: {
          entries: [
            {
              name: 'Content-Type',
              value: 'application/json',
            },
          ],
        },
      },
    },
  };
}

export function makeSet({
  name,
  assignments,
  includeOtherFields = false,
  executeOnce = false,
  position = [0, 300],
}) {
  const node = {
    name,
    type: 'n8n-nodes-base.set',
    typeVersion: 3.4,
    position,
    parameters: {
      mode: 'manual',
      duplicateItem: false,
      assignments: {
        assignments: assignments.map((a, idx) => ({
          id: a.id || `field_${idx + 1}`,
          name: a.name,
          value: a.value,
          type: a.type || 'string',
        })),
      },
      includeOtherFields,
      options: {},
    },
  };

  if (executeOnce) {
    node.executeOnce = true;
  }

  return node;
}

export function makeIfBoolean({
  name,
  leftValue,
  position = [0, 300],
}) {
  return {
    name,
    type: 'n8n-nodes-base.if',
    typeVersion: 2.3,
    position,
    parameters: {
      conditions: {
        options: {
          caseSensitive: true,
          leftValue: '',
          typeValidation: 'strict',
          version: 3,
        },
        combinator: 'and',
        conditions: [
          {
            id: deterministicId(`cond::${name}`),
            leftValue,
            rightValue: false,
            operator: {
              type: 'boolean',
              operation: 'true',
              singleValue: true,
            },
          },
        ],
      },
      options: {},
    },
  };
}

export function makeCode({
  name,
  jsCode,
  mode = 'runOnceForAllItems',
  position = [0, 300],
  notes,
}) {
  const node = {
    name,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position,
    parameters: {
      mode,
      language: 'javaScript',
      jsCode,
    },
  };

  if (notes) {
    node.notes = notes;
  }

  return node;
}

export function makeExecuteTrigger({
  name = 'When Executed by Another Workflow',
  inputs,
  position = [0, 300],
}) {
  return {
    name,
    type: 'n8n-nodes-base.executeWorkflowTrigger',
    typeVersion: 1.1,
    position,
    parameters: {
      workflowInputs: {
        values: inputs.map((input) => ({
          name: input.name,
          type: input.type || 'string',
        })),
      },
    },
  };
}

export function makeExecuteWorkflow({
  name,
  targetWorkflowName,
  placeholderId,
  inputs,
  position = [0, 300],
  continueOnError = true,
  retry = true,
}) {
  const schema = Object.keys(inputs).map((key) => ({
    id: key,
    displayName: key,
    required: false,
    defaultMatch: false,
    display: true,
    canBeUsedToMatch: true,
    type: inputs[key].type || 'string',
    removed: false,
  }));

  const value = {};

  for (const [key, cfg] of Object.entries(inputs)) {
    value[key] = cfg.value;
  }

  const node = {
    name,
    type: 'n8n-nodes-base.executeWorkflow',
    typeVersion: 1.3,
    position,
    parameters: {
      workflowId: {
        __rl: true,
        value: placeholderId,
        mode: 'id',
        cachedResultName: targetWorkflowName,
      },
      workflowInputs: {
        mappingMode: 'defineBelow',
        value,
        matchingColumns: [],
        schema,
        attemptToConvertTypes: false,
        convertFieldsToString: false,
      },
      options: {
        waitForSubWorkflow: true,
      },
    },
  };

  if (retry) {
    node.retryOnFail = true;
    node.maxTries = 2;
    node.waitBetweenTries = 5000;
  }

  if (continueOnError) {
    node.onError = 'continueErrorOutput';
  }

  return node;
}

export function makeHttpGet({
  name,
  url,
  queryParams = [],
  timeoutMs = 10000,
  position = [0, 300],
  continueOnError = true,
}) {
  const node = {
    name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position,
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 5000,
    parameters: {
      method: 'GET',
      url,
      authentication: 'none',
      sendQuery: queryParams.length > 0,
      specifyQuery: 'keypair',
      queryParameters: {
        parameters: queryParams,
      },
      options: {
        timeout: timeoutMs,
      },
    },
  };

  if (continueOnError) {
    node.onError = 'continueErrorOutput';
  }

  return node;
}

/**
 * Adds a Gemini AI Agent + Gemini Chat Model
 * + Structured Output Parser.
 *
 * Automatic parser fixing is disabled to avoid additional
 * Gemini API requests.
 *
 * Automatic AI Agent retries are disabled.
 *
 * Errors are routed through continueErrorOutput so that
 * failures can be handled by the workflow.
 */
export function addGeminiStructuredAgent(
  wf,
  {
    agentName,
    promptExpr,
    systemMessage,
    outputSchema,
    model,
    fixerModel,
    credentialId,
    credentialName,
    temperature = 0.1,
    position = [600, 260],
  }
) {
  const [x, y] = position;

  const llmName = `${agentName} Model`;
  const parserName = `${agentName} Parser`;

  // Main AI Agent
  addNode(wf, {
    name: agentName,
    type: '@n8n/n8n-nodes-langchain.agent',
    typeVersion: 3.1,
    position: [x, y],
    onError: 'continueErrorOutput',
    parameters: {
      promptType: 'define',
      text: promptExpr,
      hasOutputParser: true,
      options: {
        systemMessage,
        maxIterations: 10,
      },
    },
  });

  // Main Gemini Chat Model
  addNode(wf, {
    name: llmName,
    type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
    typeVersion: 1.2,
    position: [x - 140, y + 240],
    parameters: {
      modelName: model,
      options: {
        temperature,
      },
    },
    credentials: {
      googlePalmApi: {
        id: credentialId,
        name: credentialName,
      },
    },
  });

  // Structured Output Parser
  addNode(wf, {
    name: parserName,
    type: '@n8n/n8n-nodes-langchain.outputParserStructured',
    typeVersion: 1.3,
    position: [x + 140, y + 240],
    parameters: {
      schemaType: 'manual',
      inputSchema: JSON.stringify(outputSchema, null, 2),
      autoFix: false,
      customizeRetryPrompt: false,
      prompt: `Instructions:
--------------
{instructions}
--------------
Completion:
--------------
{completion}
--------------
Error:
--------------
{error}
--------------

Validate the JSON against the schema.
Do not generate or repair new content.
Respond with raw JSON only.
Do not wrap the output in a markdown code block.`,
    },
  });

  // Connect the AI components
  connect(wf, llmName, agentName, {
    type: 'ai_languageModel',
  });

  connect(wf, parserName, agentName, {
    type: 'ai_outputParser',
  });

  return {
    agentName,
    llmName,
    parserName,
  };
}

export function makeStickyNote({
  name = 'Sticky Note',
  content = '',
  position = [0, 0],
  width = 420,
  height = 180,
  color = 5,
}) {
  return {
    name,
    type: 'n8n-nodes-base.stickyNote',
    typeVersion: 1,
    position,
    parameters: {
      content,
      width,
      height,
      color,
    },
  };
}
