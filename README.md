# CDSS Multi-Agent n8n Automation

Automated workflow generator and **n8n REST API deployer** for your **AI-powered Multi-Agent Clinical Decision Support System (CDSS)** prototype (aligned with your 13-page Project Guide & Implementation Blueprint).

> **Important Boundary:** Prototype / synthetic-data system only. Not a validated medical device or production clinical system. It assists clinicians and **never** independently diagnoses, prescribes, or authorizes treatment.

---

## Implemented Workflows (`WF_01` – `WF_10`)

| Workflow | Role in Blueprint | Key Capabilities |
|---|---|---|
| `WF_01_Main_Orchestrator` | Orchestrator Agent | Webhook intake (`POST /webhook/cdss/case-review`), metadata enrichment, schema validator + **400 error branch**, privacy block gate (`422`), stage orchestration with error isolation, traceable final response |
| `WF_02_Document_Agent` | Document Agent + Privacy Gate | Age-band normalization, **deterministic PII validator (`privacy-rules-v1.0`)** that blocks external OpenAI calls if identifiers appear, OpenAI structured fact extraction |
| `WF_03_Patient_Context_Agent` | Patient Context Agent | Pseudonymous `patient_id` lookup (`PATIENT_001`, `PATIENT_002`, `PATIENT_DUP`, or explicit `"No previous records available in the connected data sources"`), ready to swap to PostgreSQL |
| `WF_04_Clinical_Analysis_Agent` | Clinical Analysis Agent | OpenAI structured analysis labeled `analysis_not_confirmed_diagnosis`, highlights gaps & clinician questions |
| `WF_05_Medical_Research_Agent` | Medical Research Agent | Live **NCBI PubMed E-utilities** search (`esearch` + `esummary`) returning real PMIDs/DOIs/URLs; never fabricates citations |
| `WF_06_Guidelines_Agent` | Guidelines Agent | Curated versioned guideline repository (WHO, ICMR, NICE, NCCN) with jurisdiction & access-status checks |
| `WF_07_Evidence_Agent` | Evidence Agent | OpenAI verification + **deterministic source-ID provenance gate** using exact 5-level vocabulary (`Supported`, `Partially supported`, `Unsupported`, `Conflicting`, `Not verified`) |
| `WF_08_Recommendation_Agent` | Recommendation Agent | Cautious, evidence-linked options & clinician questions using verified/qualified evidence only |
| `WF_09_Report_Agent` | Report Agent | Assembles traceable JSON report + printable `report_html`, component status ledger, and `pending_clinician_review` status |
| `WF_10_Clinician_Review_Gate` | Human Review Gate | `POST /webhook/cdss/clinician-review` endpoint to record clinician approval, edits, rejection, and audit trail |

---

## Quick Start (3 Easy Steps)

### 1. Create your `.env` file
Copy `.env.example` to `.env` and add your n8n API key:
1. Open n8n at `http://localhost:5678`
2. Go to **Settings > n8n API > Create an API key**
3. Copy `.env.example` → `.env` and set:
   ```env
   N8N_BASE_URL=http://localhost:5678
   N8N_API_KEY=paste_your_key_here
   ```
*(Make sure you also have an **OpenAI** credential saved in n8n under **Credentials > Add Credential > OpenAI** — the deploy script will auto-detect it!)*

### 2. Generate & Auto-Deploy all 10 workflows into n8n
Run this in `c:\Users\KRISHA GOHEL\Downloads\PROJECT`:
```powershell
npm run build-and-deploy
```
This automatically:
- Generates all 10 workflow JSON files in `./workflows/`
- Creates or updates `WF_02`..`WF_10` in your local n8n via REST API (updates by name, no duplicates!)
- Injects the real server-assigned sub-workflow IDs into `WF_01_Main_Orchestrator`
- Activates the webhook endpoints and saves `deployment-manifest.json`

### 3. Run the Synthetic Test Suite
```powershell
npm run test:cdss
```
Exercises all 5 synthetic cases from your Project Guide:
1. Valid synthetic case (`PATIENT_001` / `CASE_001`) → `200` Traceable Draft Report
2. Missing `case_id` → `400` Validation Error
3. Direct identifier in document (`John Doe`, `555-0199`) → `422` Privacy Gate Blocked
4. Unknown patient (`PATIENT_999`) → explicit `"No previous records available in the connected data sources"`
5. Clinician Review Gate (`POST /webhook/cdss/clinician-review`) → `200` Audit Recorded
