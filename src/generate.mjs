import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDSS_CONFIG } from '../config/cdss.config.mjs';
import { loadEnv } from './lib/env.mjs';
import { buildWf01MainOrchestrator } from './generators/wf01-main-orchestrator.mjs';
import { buildWf02DocumentAgent } from './generators/wf02-document-agent.mjs';
import { buildWf03PatientContextAgent } from './generators/wf03-patient-context-agent.mjs';
import { buildWf04ClinicalAnalysisAgent } from './generators/wf04-clinical-analysis-agent.mjs';
import { buildWf05MedicalResearchAgent } from './generators/wf05-medical-research-agent.mjs';
import { buildWf06GuidelinesAgent } from './generators/wf06-guidelines-agent.mjs';
import { buildWf07EvidenceAgent } from './generators/wf07-evidence-agent.mjs';
import { buildWf08RecommendationAgent } from './generators/wf08-recommendation-agent.mjs';
import { buildWf09ReportAgent } from './generators/wf09-report-agent.mjs';
import { buildWf10ClinicianReviewGate } from './generators/wf10-clinician-review-gate.mjs';
export function buildSubWorkflows(cfg = CDSS_CONFIG) {
  return [
    buildWf02DocumentAgent(cfg),
    buildWf03PatientContextAgent(cfg),
    buildWf04ClinicalAnalysisAgent(cfg),
    buildWf05MedicalResearchAgent(cfg),
    buildWf06GuidelinesAgent(cfg),
    buildWf07EvidenceAgent(cfg),
    buildWf08RecommendationAgent(cfg),
    buildWf09ReportAgent(cfg),
    buildWf10ClinicianReviewGate(cfg),
  ];
}
export function buildAllWorkflows(cfg = CDSS_CONFIG, workflowIds = {}) {
  const subs = buildSubWorkflows(cfg);
  const orchestrator = buildWf01MainOrchestrator(cfg, workflowIds);
  return [orchestrator, ...subs];
}
export function writeWorkflowFiles(workflows, outDir = path.resolve(process.cwd(), 'workflows')) {
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const wf of workflows) {
    const filePath = path.join(outDir, `${wf.name}.json`);
    fs.writeFileSync(filePath, JSON.stringify(wf, null, 2) + '\n', 'utf8');
    written.push(filePath);
  }
  return written;
}
const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  loadEnv();
  // Prevent a raw Gemini API key from being used as an n8n credential ID.
  if ((process.env.GEMINI_CREDENTIAL_ID || '').trim().startsWith('AIza')) {
    console.error(
      '[SECURITY ERROR] GEMINI_CREDENTIAL_ID looks like a raw Google Gemini API key. Never put an API key in GEMINI_CREDENTIAL_ID; it expects the n8n credential ID from n8n -> Credentials -> Details.'
    );
    process.exit(1);
  }
  const cfg = {
    ...CDSS_CONFIG,
    gemini: {
      ...CDSS_CONFIG.gemini,
      defaultModel: process.env.GEMINI_MODEL || CDSS_CONFIG.gemini.defaultModel,
      fixerModel: process.env.GEMINI_FIXER_MODEL || CDSS_CONFIG.gemini.fixerModel,
      credentialId: process.env.GEMINI_CREDENTIAL_ID || CDSS_CONFIG.gemini.credentialId,
      credentialName: process.env.GEMINI_CREDENTIAL_NAME || CDSS_CONFIG.gemini.credentialName,
    },
  };
  const workflows = buildAllWorkflows(cfg);
  const files = writeWorkflowFiles(workflows);
  console.log(`Generated ${files.length} n8n workflows in ./workflows/:`);
  for (const f of files) {
    console.log(`  - ${path.basename(f)}`);
  }
}