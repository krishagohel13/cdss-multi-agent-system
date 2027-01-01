/**
 * Central configuration for the CDSS Multi-Agent n8n Workflow Generator.
 * Edit models, webhook paths, or workflow names here and re-run `npm run build-and-deploy`.
 */

export const CDSS_CONFIG = {
  systemName: 'clinical_decision_support_system',
  privacyRuleVersion: 'privacy-rules-v1.0',
  

gemini: {
  defaultModel: process.env.GEMINI_MODEL || 'models/gemini-3-flash-preview',
  fixerModel: process.env.GEMINI_FIXER_MODEL || 'models/gemini-3-flash-preview',
  credentialId: process.env.GEMINI_CREDENTIAL_ID || 'REPLACE_WITH_GEMINI_CRED_ID',
  credentialName: process.env.GEMINI_CREDENTIAL_NAME || 'Google Gemini(PaLM) Api account',
},

  webhooks: {
    orchestratorPath: 'cdss/case-review',
    clinicianReviewPath: 'cdss/clinician-review',
  },

  research: {
    ncbiBaseUrl: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils',
    maxResults: 5,
    timeoutMs: 10000,
  },

  workflows: {
    orchestrator: 'WF_01_Main_Orchestrator',
    documentAgent: 'WF_02_Document_Agent',
    patientContextAgent: 'WF_03_Patient_Context_Agent',
    clinicalAnalysisAgent: 'WF_04_Clinical_Analysis_Agent',
    medicalResearchAgent: 'WF_05_Medical_Research_Agent',
    guidelinesAgent: 'WF_06_Guidelines_Agent',
    evidenceAgent: 'WF_07_Evidence_Agent',
    recommendationAgent: 'WF_08_Recommendation_Agent',
    reportAgent: 'WF_09_Report_Agent',
    clinicianReviewGate: 'WF_10_Clinician_Review_Gate',
  },
};
