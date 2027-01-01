import { CDSS_CONFIG } from '../../config/cdss.config.mjs';
import {
  addNode,
  connect,
  createWorkflowSkeleton,
  makeCode,
  makeExecuteTrigger,
  makeHttpGet,
  makeIfBoolean,
  makeSet,
  makeStickyNote,
} from '../lib/n8n-builders.mjs';

export function buildWf05MedicalResearchAgent(cfg = CDSS_CONFIG) {
  const wf = createWorkflowSkeleton(cfg.workflows.medicalResearchAgent);

  addNode(
    wf,
    makeStickyNote({
      name: 'Medical Research Overview',
      content:
        '### WF_05 Medical Research Agent (PubMed / NCBI E-utilities)\nQueries real PubMed records via NCBI esearch + esummary. Never fabricates PMIDs or citations; flags empty or failed searches transparently.',
      position: [40, 20],
      width: 560,
      height: 140,
      color: 5,
    })
  );

  addNode(
    wf,
    makeExecuteTrigger({
      inputs: [
        { name: 'workflow_id', type: 'string' },
        { name: 'case_id', type: 'string' },
        { name: 'patient_id', type: 'string' },
        { name: 'clinical_query', type: 'string' },
        { name: 'age_band', type: 'string' },
        { name: 'sex', type: 'string' },
      ],
      position: [60, 280],
    })
  );

  addNode(
    wf,
    makeCode({
      name: 'Build Safe PubMed Query',
      position: [300, 280],
      jsCode: `
const input = $input.first().json || {};
const raw = String(input.clinical_query || 'pulmonary lesion evaluation').trim();
// Keep clinical keywords only; strip any accidental punctuation
const cleanTerm = raw.replace(/[^a-zA-Z0-9\\s-]/g, ' ').replace(/\\s+/g, ' ').trim() || 'lung lesion';
return [{
  json: {
    workflow_id: input.workflow_id || 'WF-UNKNOWN',
    case_id: input.case_id || 'CASE-UNKNOWN',
    patient_id: input.patient_id || 'PATIENT-UNKNOWN',
    search_term: cleanTerm,
    age_band: input.age_band || 'unspecified',
    sex: input.sex || 'unspecified',
  },
}];
      `.trim(),
    })
  );

  addNode(
    wf,
    makeHttpGet({
      name: 'PubMed E-Search',
      url: `${cfg.research.ncbiBaseUrl}/esearch.fcgi`,
      queryParams: [
        { name: 'db', value: 'pubmed' },
        { name: 'retmode', value: 'json' },
        { name: 'retmax', value: String(cfg.research.maxResults) },
        { name: 'sort', value: 'relevance' },
        { name: 'term', value: '={{ $json.search_term }}' },
      ],
      timeoutMs: cfg.research.timeoutMs,
      position: [540, 280],
    })
  );

  addNode(
    wf,
    makeIfBoolean({
      name: 'If PMIDs Found',
      leftValue: '={{ Array.isArray($json.esearchresult?.idlist) && $json.esearchresult.idlist.length > 0 }}',
      position: [780, 240],
    })
  );

  addNode(
    wf,
    makeHttpGet({
      name: 'PubMed E-Summary',
      url: `${cfg.research.ncbiBaseUrl}/esummary.fcgi`,
      queryParams: [
        { name: 'db', value: 'pubmed' },
        { name: 'retmode', value: 'json' },
        { name: 'id', value: "={{ $json.esearchresult.idlist.join(',') }}" },
      ],
      timeoutMs: cfg.research.timeoutMs,
      position: [1040, 160],
    })
  );

  addNode(
    wf,
    makeCode({
      name: 'Format PubMed Envelope',
      position: [1300, 140],
      jsCode: `
const meta = $('Build Safe PubMed Query').first().json;
const summaryResp = $input.first().json || {};
const resultObj = summaryResp.result || {};
const uids = Array.isArray(resultObj.uids) ? resultObj.uids : [];

const articles = uids.map((uid) => {
  const item = resultObj[uid] || {};
  const articleIds = Array.isArray(item.articleids) ? item.articleids : [];
  const doiObj = articleIds.find((a) => a.idtype === 'doi');
  const pmcObj = articleIds.find((a) => a.idtype === 'pmc');
  return {
    source_id: 'PMID:' + uid,
    pmid: String(uid),
    pmcid: pmcObj ? pmcObj.value : null,
    doi: doiObj ? doiObj.value : null,
    title: item.title || 'Untitled PubMed record',
    authors: Array.isArray(item.authors) ? item.authors.slice(0, 5).map((a) => a.name) : [],
    journal: item.fulljournalname || item.source || 'Unknown journal',
    publication_date: item.pubdate || 'Unknown date',
    study_type: Array.isArray(item.pubtype) ? item.pubtype : [],
    url: 'https://pubmed.ncbi.nlm.nih.gov/' + uid + '/',
    access_status: pmcObj ? 'abstract_and_pmc_indexed' : 'pubmed_metadata_only',
    limitations: 'Metadata/abstract summary only; full-text verification and clinical applicability check required.',
  };
});

return [{
  json: {
    workflow_id: meta.workflow_id,
    case_id: meta.case_id,
    patient_id: meta.patient_id,
    agent_name: 'medical_research',
    status: articles.length > 0 ? 'success' : 'partial',
    data: {
      query_used: meta.search_term,
      source_provider: 'NCBI PubMed E-utilities',
      candidate_studies: articles,
      total_found: articles.length,
    },
    errors: [],
    metadata: {
      created_at: new Date().toISOString(),
      source_references: articles.map((a) => a.source_id),
    },
  },
}];
      `.trim(),
    })
  );

  addNode(
    wf,
    makeSet({
      name: 'Return Empty Research Envelope',
      position: [1060, 360],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('Build Safe PubMed Query').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('Build Safe PubMed Query').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('Build Safe PubMed Query').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'medical_research', type: 'string' },
        { name: 'status', value: 'partial', type: 'string' },
        {
          name: 'data',
          value:
            "={{ ({ query_used: $('Build Safe PubMed Query').first().json.search_term, source_provider: 'NCBI PubMed E-utilities', candidate_studies: [], total_found: 0, note: 'No matching PubMed articles returned; citations not fabricated.' }) }}",
          type: 'object',
        },
        { name: 'errors', value: '={{ [] }}', type: 'array' },
        {
          name: 'metadata',
          value: '={{ ({ created_at: $now.toISO(), source_references: [] }) }}',
          type: 'object',
        },
      ],
    })
  );

  addNode(
    wf,
    makeSet({
      name: 'Return Research Failed Envelope',
      position: [1060, 520],
      includeOtherFields: false,
      assignments: [
        { name: 'workflow_id', value: "={{ $('Build Safe PubMed Query').first().json.workflow_id }}", type: 'string' },
        { name: 'case_id', value: "={{ $('Build Safe PubMed Query').first().json.case_id }}", type: 'string' },
        { name: 'patient_id', value: "={{ $('Build Safe PubMed Query').first().json.patient_id }}", type: 'string' },
        { name: 'agent_name', value: 'medical_research', type: 'string' },
        { name: 'status', value: 'failed', type: 'string' },
        {
          name: 'data',
          value:
            "={{ ({ query_used: $('Build Safe PubMed Query').first().json.search_term, source_provider: 'NCBI PubMed E-utilities', candidate_studies: [], total_found: 0 }) }}",
          type: 'object',
        },
        {
          name: 'errors',
          value: '={{ ([{ code: "pubmed_http_error", message: $json.error?.message || $json.message || "NCBI PubMed request failed" }]) }}',
          type: 'array',
        },
        {
          name: 'metadata',
          value: '={{ ({ created_at: $now.toISO(), source_references: [] }) }}',
          type: 'object',
        },
      ],
    })
  );

  connect(wf, 'When Executed by Another Workflow', 'Build Safe PubMed Query');
  connect(wf, 'Build Safe PubMed Query', 'PubMed E-Search');
  connect(wf, 'PubMed E-Search', 'If PMIDs Found', { fromIndex: 0 });
  connect(wf, 'PubMed E-Search', 'Return Research Failed Envelope', { fromIndex: 1 });
  connect(wf, 'If PMIDs Found', 'PubMed E-Summary', { fromIndex: 0 });
  connect(wf, 'If PMIDs Found', 'Return Empty Research Envelope', { fromIndex: 1 });
  connect(wf, 'PubMed E-Summary', 'Format PubMed Envelope', { fromIndex: 0 });
  connect(wf, 'PubMed E-Summary', 'Return Research Failed Envelope', { fromIndex: 1 });

  return wf;
}
